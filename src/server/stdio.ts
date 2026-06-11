#!/usr/bin/env node
/**
 * DEV-ONLY stdio entrypoint.
 *
 * Runs the governed MCP server over stdio for local single-tenant
 * experimentation WITHOUT the agent-key gateway: there is no bearer token and
 * no fail-closed authentication on this path. The tool envelope still
 * enforces tenant scope against a static dev principal (CUSTODIAN_TENANT,
 * default "acme"), and every decision is still audited.
 *
 * Never expose this transport beyond your own machine; the deployable
 * surface is the HTTP gateway (`npm start`).
 */
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { buildMcpServer } from "./mcpServer.js";
import { JsonlAuditSink } from "../audit/auditSink.js";
import { JsonKnowledgeStore } from "../store/jsonKnowledgeStore.js";
import type { Principal } from "../gateway/principal.js";

async function main(): Promise<void> {
  const tenant = process.env.CUSTODIAN_TENANT ?? "acme";
  const dataFile = process.env.CUSTODIAN_DATA_FILE ?? "data/seed/knowledge.json";
  const auditFile = process.env.CUSTODIAN_AUDIT_FILE ?? "data/audit-stdio.jsonl";

  const principal: Principal = {
    keyId: "dev_stdio",
    tenants: [tenant],
    label: "stdio-dev",
  };

  const server = buildMcpServer({
    principal,
    store: await JsonKnowledgeStore.open(dataFile),
    audit: new JsonlAuditSink(auditFile),
  });

  await server.connect(new StdioServerTransport());
  console.error(
    `custodian-mcp stdio (DEV ONLY, no gateway) — tenant '${tenant}', data ${dataFile}, audit ${auditFile}`,
  );
}

main().catch((error: unknown) => {
  console.error("failed to start custodian-mcp stdio server:", error);
  process.exit(1);
});
