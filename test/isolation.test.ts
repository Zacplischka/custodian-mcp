import { describe, expect, it } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { buildMcpServer } from "../src/server/mcpServer.js";
import { MemoryAuditSink } from "../src/audit/auditSink.js";
import { JsonKnowledgeStore } from "../src/store/jsonKnowledgeStore.js";
import { syntheticSeedEntries } from "../src/seed/syntheticData.js";
import type { Principal } from "../src/gateway/principal.js";

/**
 * Tenant-isolation matrix exercised through the REAL registered tools (via
 * the SDK's in-memory transport), with in-memory fakes for store and audit.
 */

async function connect(principal: Principal, audit = new MemoryAuditSink()) {
  const store = JsonKnowledgeStore.inMemory(syntheticSeedEntries());
  const server: McpServer = buildMcpServer({ principal, store, audit });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "isolation-test", version: "0.0.0" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return { client, audit, store };
}

function payloadOf(result: CallToolResult): Record<string, unknown> {
  const first = result.content[0];
  if (first === undefined || first.type !== "text") throw new Error("expected text content");
  return JSON.parse(first.text) as Record<string, unknown>;
}

const ACME_ONLY: Principal = { keyId: "key_acme", tenants: ["acme"] };
const MULTI: Principal = { keyId: "key_multi", tenants: ["acme", "globex"] };

describe("tenant isolation matrix (tools over in-memory transport)", () => {
  it("read tools intersect with the allow-list when no tenants are requested", async () => {
    const { client } = await connect(MULTI);
    const result = (await client.callTool({
      name: "search_knowledge",
      arguments: { query: "retention" },
    })) as CallToolResult;
    const payload = payloadOf(result);
    expect(payload.scope).toEqual(["acme", "globex"]);
    const tenants = new Set(
      (payload.results as Array<{ tenant: string }>).map((r) => r.tenant),
    );
    expect(tenants.has("acme")).toBe(true);
    expect(tenants.has("globex")).toBe(true);
    expect(tenants.has("initech")).toBe(false); // never the third tenant
    await client.close();
  });

  const readTools = ["search_knowledge", "browse_recent", "knowledge_stats"] as const;

  for (const tool of readTools) {
    it(`${tool}: requesting an out-of-scope tenant is a structured, audited deny`, async () => {
      const { client, audit } = await connect(ACME_ONLY);
      const args: Record<string, unknown> = { tenants: ["globex"] };
      if (tool === "search_knowledge") args.query = "retention";
      const result = (await client.callTool({ name: tool, arguments: args })) as CallToolResult;
      expect(result.isError).toBe(true);
      expect(payloadOf(result)).toMatchObject({
        error: "tenant_out_of_scope",
        requestedTenants: ["globex"],
        allowedTenants: ["acme"],
      });
      const denies = audit.ofKind("authz").filter((e) => e.decision === "deny");
      expect(denies).toHaveLength(1);
      expect(denies[0]?.tool).toBe(tool);
      await client.close();
    });
  }

  it("a mixed request (allowed + forbidden tenant) is denied outright, not silently narrowed", async () => {
    const { client } = await connect(ACME_ONLY);
    const result = (await client.callTool({
      name: "browse_recent",
      arguments: { tenants: ["acme", "initech"] },
    })) as CallToolResult;
    expect(result.isError).toBe(true);
    expect(payloadOf(result).error).toBe("tenant_out_of_scope");
    await client.close();
  });

  it("writes to an allowed tenant succeed; writes to any other tenant are denied", async () => {
    const { client, audit, store } = await connect(ACME_ONLY);

    const denied = (await client.callTool({
      name: "capture_knowledge",
      arguments: { tenant: "globex", title: "Sneaky", body: "should never land" },
    })) as CallToolResult;
    expect(denied.isError).toBe(true);
    expect(payloadOf(denied).error).toBe("tenant_out_of_scope");

    const allowed = (await client.callTool({
      name: "capture_knowledge",
      arguments: { tenant: "acme", title: "Legit", body: "captured in scope", kind: "decision" },
    })) as CallToolResult;
    expect(allowed.isError).toBeUndefined();

    // The denied write must not exist anywhere in the store.
    const globexRecent = await store.recent(["globex"], 50);
    expect(globexRecent.some((e) => e.title === "Sneaky")).toBe(false);
    const acmeRecent = await store.recent(["acme"], 50);
    expect(acmeRecent.some((e) => e.title === "Legit")).toBe(true);

    const rows = audit.ofKind("authz");
    expect(rows.filter((e) => e.decision === "deny")).toHaveLength(1);
    expect(rows.filter((e) => e.decision === "allow")).toHaveLength(1);
    await client.close();
  });

  it("knowledge_stats never reports tenants outside the allow-list", async () => {
    const { client } = await connect(ACME_ONLY);
    const result = (await client.callTool({
      name: "knowledge_stats",
      arguments: {},
    })) as CallToolResult;
    const payload = payloadOf(result);
    expect(payload.scope).toEqual(["acme"]);
    expect((payload.tenants as Array<{ tenant: string }>).map((t) => t.tenant)).toEqual(["acme"]);
    await client.close();
  });

  it("the server exposes exactly the four governed tools", async () => {
    const { client } = await connect(ACME_ONLY);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "browse_recent",
      "capture_knowledge",
      "knowledge_stats",
      "search_knowledge",
    ]);
    await client.close();
  });
});
