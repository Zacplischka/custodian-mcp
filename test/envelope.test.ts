import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createEnvelope, resolveTenantScope, type GovernedToolSpec } from "../src/server/envelope.js";
import { MemoryAuditSink } from "../src/audit/auditSink.js";
import type { Principal } from "../src/gateway/principal.js";

const PRINCIPAL: Principal = { keyId: "key_test", tenants: ["acme", "globex"] };
const NOW = () => new Date("2026-06-01T00:00:00Z");

const readShape = {
  tenants: z.array(z.string().min(1)).min(1).optional(),
  limit: z.number().int().min(1).max(50).default(10),
};

interface Recorded {
  args: unknown;
  scope: readonly string[];
}

function makeReadSpec(calls: Recorded[]): GovernedToolSpec<typeof readShape> {
  return {
    name: "test_read",
    title: "Test read",
    description: "test",
    shape: readShape,
    access: { mode: "read", requestedTenants: (args) => args.tenants },
    handler: (args, scope) => {
      calls.push({ args, scope });
      return Promise.resolve({ ok: true, scope: [...scope] });
    },
  };
}

const writeShape = { tenant: z.string().min(1), body: z.string().min(1) };

function makeWriteSpec(calls: Recorded[]): GovernedToolSpec<typeof writeShape> {
  return {
    name: "test_write",
    title: "Test write",
    description: "test",
    shape: writeShape,
    access: { mode: "write", targetTenant: (args) => args.tenant },
    handler: (args, scope) => {
      calls.push({ args, scope });
      return Promise.resolve({ wrote: true });
    },
  };
}

function payloadOf(result: { content: Array<{ type: "text"; text: string }> }): Record<string, unknown> {
  const first = result.content[0];
  if (first === undefined) throw new Error("empty content");
  return JSON.parse(first.text) as Record<string, unknown>;
}

describe("resolveTenantScope", () => {
  it("read with no requested tenants grants the full allow-list", () => {
    const result = resolveTenantScope(
      { mode: "read", requestedTenants: () => undefined },
      {},
      PRINCIPAL,
    );
    expect(result).toEqual({ ok: true, scope: ["acme", "globex"], requestedTenants: [] });
  });

  it("read intersects: an allowed subset is granted exactly", () => {
    const result = resolveTenantScope(
      { mode: "read", requestedTenants: () => ["globex", "globex"] },
      {},
      PRINCIPAL,
    );
    expect(result).toEqual({ ok: true, scope: ["globex"], requestedTenants: ["globex"] });
  });

  it("read denies when any requested tenant is outside the allow-list", () => {
    const result = resolveTenantScope(
      { mode: "read", requestedTenants: () => ["acme", "initech"] },
      {},
      PRINCIPAL,
    );
    expect(result).toEqual({
      ok: false,
      reason: "tenant_out_of_scope",
      requestedTenants: ["acme", "initech"],
      allowedTenants: ["acme", "globex"],
    });
  });

  it("write requires the target tenant on the allow-list", () => {
    expect(resolveTenantScope({ mode: "write", targetTenant: () => "acme" }, {}, PRINCIPAL)).toEqual({
      ok: true,
      scope: ["acme"],
      requestedTenants: ["acme"],
    });
    expect(
      resolveTenantScope({ mode: "write", targetTenant: () => "initech" }, {}, PRINCIPAL),
    ).toMatchObject({ ok: false, reason: "tenant_out_of_scope" });
  });
});

describe("envelope: parse-then-authorize ordering", () => {
  it("valid call: handler runs with defaults applied and granted scope; one allow audit row", async () => {
    const audit = new MemoryAuditSink();
    const calls: Recorded[] = [];
    const run = createEnvelope(makeReadSpec(calls), { principal: PRINCIPAL, audit, now: NOW });

    const result = await run({ tenants: ["acme"] });
    expect(result.isError).toBeUndefined();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.scope).toEqual(["acme"]);
    expect((calls[0]?.args as { limit: number }).limit).toBe(10); // zod default applied

    expect(audit.ofKind("authz")).toHaveLength(1);
    expect(audit.ofKind("authz")[0]).toMatchObject({
      decision: "allow",
      reason: "tenant_scope_granted",
      tool: "test_read",
      keyId: "key_test",
      requestedTenants: ["acme"],
      grantedTenants: ["acme"],
    });
  });

  it("invalid args: structured error, handler never runs, no authz audit row", async () => {
    const audit = new MemoryAuditSink();
    const calls: Recorded[] = [];
    const run = createEnvelope(makeReadSpec(calls), { principal: PRINCIPAL, audit, now: NOW });

    const result = await run({ limit: "ten" });
    expect(result.isError).toBe(true);
    expect(payloadOf(result)).toMatchObject({ error: "invalid_arguments", tool: "test_read" });
    expect(calls).toHaveLength(0);
    expect(audit.events).toHaveLength(0);
  });

  it("parse runs BEFORE authorize: args both invalid and out-of-scope report invalid_arguments, not a deny", async () => {
    const audit = new MemoryAuditSink();
    const calls: Recorded[] = [];
    const run = createEnvelope(makeReadSpec(calls), { principal: PRINCIPAL, audit, now: NOW });

    // tenants asks for forbidden "initech" AND limit is the wrong type.
    const result = await run({ tenants: ["initech"], limit: "lots" });
    expect(result.isError).toBe(true);
    expect(payloadOf(result).error).toBe("invalid_arguments");
    expect(calls).toHaveLength(0);
    expect(audit.ofKind("authz")).toHaveLength(0); // authorizer never reached
  });

  it("unknown extra arguments are rejected by the strict parse", async () => {
    const audit = new MemoryAuditSink();
    const calls: Recorded[] = [];
    const run = createEnvelope(makeReadSpec(calls), { principal: PRINCIPAL, audit, now: NOW });

    const result = await run({ tenants: ["acme"], sneaky: true });
    expect(result.isError).toBe(true);
    expect(payloadOf(result).error).toBe("invalid_arguments");
    expect(calls).toHaveLength(0);
  });

  it("out-of-scope read: structured deny, handler never runs, one deny audit row", async () => {
    const audit = new MemoryAuditSink();
    const calls: Recorded[] = [];
    const run = createEnvelope(makeReadSpec(calls), { principal: PRINCIPAL, audit, now: NOW });

    const result = await run({ tenants: ["initech"] });
    expect(result.isError).toBe(true);
    expect(payloadOf(result)).toMatchObject({
      error: "tenant_out_of_scope",
      requestedTenants: ["initech"],
      allowedTenants: ["acme", "globex"],
    });
    expect(calls).toHaveLength(0);

    const rows = audit.ofKind("authz");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      decision: "deny",
      reason: "tenant_out_of_scope",
      tool: "test_read",
      requestedTenants: ["initech"],
      grantedTenants: [],
    });
  });

  it("out-of-scope write: denied and audited, handler never runs", async () => {
    const audit = new MemoryAuditSink();
    const calls: Recorded[] = [];
    const run = createEnvelope(makeWriteSpec(calls), { principal: PRINCIPAL, audit, now: NOW });

    const denied = await run({ tenant: "initech", body: "x" });
    expect(denied.isError).toBe(true);
    expect(payloadOf(denied).error).toBe("tenant_out_of_scope");
    expect(calls).toHaveLength(0);
    expect(audit.ofKind("authz")[0]?.decision).toBe("deny");

    const allowed = await run({ tenant: "acme", body: "x" });
    expect(allowed.isError).toBeUndefined();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.scope).toEqual(["acme"]);
  });

  it("handler exceptions become structured tool_failed errors; the allow row remains", async () => {
    const audit = new MemoryAuditSink();
    const spec: GovernedToolSpec<typeof readShape> = {
      ...makeReadSpec([]),
      handler: () => Promise.reject(new Error("boom")),
    };
    const run = createEnvelope(spec, { principal: PRINCIPAL, audit, now: NOW });

    const result = await run({ tenants: ["acme"] });
    expect(result.isError).toBe(true);
    expect(payloadOf(result)).toMatchObject({ error: "tool_failed", message: "boom" });
    expect(audit.ofKind("authz")).toHaveLength(1);
    expect(audit.ofKind("authz")[0]?.decision).toBe("allow");
  });

  it("every envelope result body is valid JSON text", async () => {
    const audit = new MemoryAuditSink();
    const run = createEnvelope(makeReadSpec([]), { principal: PRINCIPAL, audit, now: NOW });
    for (const args of [{ tenants: ["acme"] }, { tenants: ["initech"] }, { limit: -1 }]) {
      const result = await run(args);
      expect(() => payloadOf(result)).not.toThrow();
    }
  });
});
