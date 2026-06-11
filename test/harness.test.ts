import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Server } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { createGateway, type GatewayDeps } from "../src/gateway/gateway.js";
import { FileKeyStore, MemoryKeyStore } from "../src/gateway/keyStore.js";
import { mintKey } from "../src/gateway/mint.js";
import { mintToken } from "../src/gateway/token.js";
import { PRINCIPAL_HEADER } from "../src/gateway/principal.js";
import { MemoryAuditSink } from "../src/audit/auditSink.js";
import { JsonKnowledgeStore } from "../src/store/jsonKnowledgeStore.js";
import { syntheticSeedEntries } from "../src/seed/syntheticData.js";

/**
 * The authz harness: boots the REAL gateway + MCP server on an ephemeral
 * port and proves the security model over real HTTP — the 401 reason matrix,
 * 503 fail-closed behaviour, principal-forgery defence, the cross-tenant
 * denial matrix, and exact audit-row counts.
 */

interface Harness {
  baseUrl: string;
  audit: MemoryAuditSink;
  close: () => Promise<void>;
}

const servers: Server[] = [];
const clients: Client[] = [];

async function startGateway(overrides: Partial<GatewayDeps> = {}): Promise<Harness> {
  const audit = (overrides.auditSink as MemoryAuditSink | undefined) ?? new MemoryAuditSink();
  const deps: GatewayDeps = {
    keyStore: overrides.keyStore ?? new MemoryKeyStore(),
    auditSink: audit,
    knowledgeStore:
      overrides.knowledgeStore ?? JsonKnowledgeStore.inMemory(syntheticSeedEntries()),
  };
  const server = createGateway(deps);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no port assigned");
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    audit,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

async function connectClient(
  baseUrl: string,
  token: string,
  extraHeaders: Record<string, string> = {},
): Promise<Client> {
  const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
    requestInit: {
      headers: { authorization: `Bearer ${token}`, ...extraHeaders },
    },
  });
  const client = new Client({ name: "authz-harness", version: "0.0.0" });
  await client.connect(transport);
  clients.push(client);
  return client;
}

function payloadOf(result: CallToolResult): Record<string, unknown> {
  const first = result.content[0];
  if (first === undefined || first.type !== "text") throw new Error("expected text content");
  return JSON.parse(first.text) as Record<string, unknown>;
}

afterEach(async () => {
  await Promise.allSettled(clients.map((c) => c.close()));
  clients.length = 0;
  for (const server of servers) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  servers.length = 0;
});

describe("401 reason matrix over real HTTP", () => {
  it("returns a structured reason for every failure mode and audits exactly one deny each", async () => {
    const revoked = mintKey({ tenants: ["acme"], label: "revoked" });
    revoked.record.revoked = true;
    const expired = mintKey({ tenants: ["acme"], expiresAt: "2020-01-01T00:00:00Z" });
    const keyStore = new MemoryKeyStore([revoked.record, expired.record]);
    const { baseUrl, audit, close } = await startGateway({ keyStore });

    const cases: Array<{ header?: string; reason: string }> = [
      { reason: "missing_token" },
      { header: "Basic abc123", reason: "malformed_token" },
      { header: "Bearer not-an-agent-key", reason: "malformed_token" },
      { header: `Bearer ${mintToken()}`, reason: "unknown_key" },
      { header: `Bearer ${revoked.token}`, reason: "revoked_key" },
      { header: `Bearer ${expired.token}`, reason: "expired_key" },
    ];

    for (const testCase of cases) {
      const response = await fetch(`${baseUrl}/mcp`, {
        method: "POST",
        headers: testCase.header !== undefined ? { authorization: testCase.header } : {},
      });
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ error: "unauthorized", reason: testCase.reason });
    }

    // Exact audit accounting: 6 requests → 6 auth-deny rows, nothing else.
    expect(audit.events).toHaveLength(6);
    expect(audit.ofKind("auth").map((e) => e.reason)).toEqual(cases.map((c) => c.reason));
    expect(audit.events.every((e) => e.decision === "deny")).toBe(true);
    await close();
  });
});

describe("503 fail-closed when the key store is unavailable", () => {
  it("an erroring key store yields 503, never anonymous passthrough", async () => {
    const keyStore = new MemoryKeyStore();
    keyStore.unavailable = true;
    const { baseUrl, audit, close } = await startGateway({ keyStore });

    const response = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: { authorization: `Bearer ${mintToken()}` },
    });
    expect(response.status).toBe(503);
    const body = (await response.json()) as { error: string };
    expect(body.error).toBe("key_store_unavailable");
    expect(audit.events).toHaveLength(1);
    expect(audit.events[0]).toMatchObject({
      kind: "auth",
      decision: "deny",
      reason: "key_store_unavailable",
    });
    await close();
  });

  it("a missing key file behind FileKeyStore also fails closed with 503", async () => {
    const dir = await mkdtemp(join(tmpdir(), "custodian-harness-"));
    const { baseUrl, close } = await startGateway({
      keyStore: new FileKeyStore(join(dir, "nonexistent-keys.json")),
    });
    const response = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: { authorization: `Bearer ${mintToken()}` },
    });
    expect(response.status).toBe(503);
    await close();
  });
});

describe("end-to-end governed tool calls over real HTTP", () => {
  it("healthz responds without auth and exposes no tenant data", async () => {
    const { baseUrl, close } = await startGateway();
    const response = await fetch(`${baseUrl}/healthz`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "ok", service: "custodian-mcp" });
    await close();
  });

  it("a valid key lists the four governed tools and searches its own tenant", async () => {
    const acme = mintKey({ tenants: ["acme"] });
    const { baseUrl, close } = await startGateway({ keyStore: new MemoryKeyStore([acme.record]) });
    const client = await connectClient(baseUrl, acme.token);

    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "browse_recent",
      "capture_knowledge",
      "knowledge_stats",
      "search_knowledge",
    ]);

    const result = (await client.callTool({
      name: "search_knowledge",
      arguments: { query: "onboarding sandbox" },
    })) as CallToolResult;
    const payload = payloadOf(result);
    expect(payload.scope).toEqual(["acme"]);
    expect((payload.results as Array<{ tenant: string }>).length).toBeGreaterThan(0);
    expect((payload.results as Array<{ tenant: string }>).every((r) => r.tenant === "acme")).toBe(
      true,
    );
    await close();
  });

  it("cross-tenant read/write denial matrix with exact audit-row counts", async () => {
    const acme = mintKey({ tenants: ["acme"] });
    const audit = new MemoryAuditSink();
    const { baseUrl, close } = await startGateway({
      keyStore: new MemoryKeyStore([acme.record]),
      auditSink: audit,
    });
    const client = await connectClient(baseUrl, acme.token);

    // Three denied calls…
    const deniedCalls: Array<{ name: string; arguments: Record<string, unknown> }> = [
      { name: "search_knowledge", arguments: { query: "retention", tenants: ["globex"] } },
      { name: "capture_knowledge", arguments: { tenant: "globex", title: "X", body: "Y" } },
      { name: "browse_recent", arguments: { tenants: ["initech"] } },
    ];
    for (const call of deniedCalls) {
      const result = (await client.callTool(call)) as CallToolResult;
      expect(result.isError).toBe(true);
      expect(payloadOf(result).error).toBe("tenant_out_of_scope");
    }

    // …and two allowed calls.
    const captured = (await client.callTool({
      name: "capture_knowledge",
      arguments: { tenant: "acme", title: "In scope", body: "synthetic harness entry" },
    })) as CallToolResult;
    expect(captured.isError).toBeUndefined();

    const search = (await client.callTool({
      name: "search_knowledge",
      arguments: { query: "synthetic harness entry", tenants: ["acme"] },
    })) as CallToolResult;
    expect(search.isError).toBeUndefined();
    expect((payloadOf(search).results as unknown[]).length).toBeGreaterThan(0);

    // Exact authz accounting: 5 tool calls → exactly 5 authz rows, 3 deny + 2 allow.
    const authzRows = audit.ofKind("authz");
    expect(authzRows).toHaveLength(5);
    expect(authzRows.filter((e) => e.decision === "deny")).toHaveLength(3);
    expect(authzRows.filter((e) => e.decision === "allow")).toHaveLength(2);
    expect(
      authzRows.filter((e) => e.decision === "deny").every((e) => e.reason === "tenant_out_of_scope"),
    ).toBe(true);
    // Every HTTP round-trip that reached a tool was authenticated first.
    expect(audit.ofKind("auth").every((e) => e.decision === "allow")).toBe(true);
    await close();
  });

  it("a multi-tenant key sees the union of its tenants and never the third", async () => {
    const multi = mintKey({ tenants: ["acme", "globex"] });
    const { baseUrl, close } = await startGateway({ keyStore: new MemoryKeyStore([multi.record]) });
    const client = await connectClient(baseUrl, multi.token);

    const result = (await client.callTool({
      name: "search_knowledge",
      arguments: { query: "retention", limit: 50 },
    })) as CallToolResult;
    const payload = payloadOf(result);
    const tenants = new Set((payload.results as Array<{ tenant: string }>).map((r) => r.tenant));
    expect(tenants.has("acme")).toBe(true);
    expect(tenants.has("globex")).toBe(true);
    expect(tenants.has("initech")).toBe(false);
    await close();
  });
});

describe("principal-forgery defence", () => {
  it("a forged principal header is stripped, flagged, and the key's real allow-list wins", async () => {
    const acme = mintKey({ tenants: ["acme"] });
    const audit = new MemoryAuditSink();
    const { baseUrl, close } = await startGateway({
      keyStore: new MemoryKeyStore([acme.record]),
      auditSink: audit,
    });

    const forgedPrincipal = JSON.stringify({
      keyId: "key_forged",
      tenants: ["acme", "globex", "initech"],
    });
    const client = await connectClient(baseUrl, acme.token, {
      [PRINCIPAL_HEADER]: forgedPrincipal,
    });

    const result = (await client.callTool({
      name: "knowledge_stats",
      arguments: {},
    })) as CallToolResult;
    const payload = payloadOf(result);
    // The verified key allows only acme — the forged header changed nothing.
    expect(payload.scope).toEqual(["acme"]);
    expect((payload.tenants as Array<{ tenant: string }>).map((t) => t.tenant)).toEqual(["acme"]);

    const flags = audit.events.filter(
      (e) => e.decision === "flag" && e.reason === "forged_principal_header_stripped",
    );
    expect(flags.length).toBeGreaterThanOrEqual(1);
    await close();
  });

  it("a forged principal header without a valid token is still a 401", async () => {
    const { baseUrl, close } = await startGateway();
    const response = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: { [PRINCIPAL_HEADER]: JSON.stringify({ keyId: "x", tenants: ["acme"] }) },
    });
    expect(response.status).toBe(401);
    expect(((await response.json()) as { reason: string }).reason).toBe("missing_token");
    await close();
  });
});

describe("audit hygiene", () => {
  it("raw tokens never appear in any audit row", async () => {
    const acme = mintKey({ tenants: ["acme"] });
    const audit = new MemoryAuditSink();
    const { baseUrl, close } = await startGateway({
      keyStore: new MemoryKeyStore([acme.record]),
      auditSink: audit,
    });
    const client = await connectClient(baseUrl, acme.token);
    await client.callTool({ name: "knowledge_stats", arguments: {} });

    const allRows = JSON.stringify(audit.events);
    expect(allRows).not.toContain(acme.token);
    expect(allRows).toContain(acme.record.keyId); // key id IS auditable
    await close();
  });
});
