#!/usr/bin/env node
/**
 * Gateway entrypoint: fail-closed agent-key gateway fronting the governed
 * knowledge MCP server over Streamable HTTP.
 *
 *   npm run seed   # generate the synthetic corpus
 *   npm run keys   # mint demo agent keys (raw tokens shown once)
 *   npm start      # this file
 */
import { createGateway } from "./gateway/gateway.js";
import { FileKeyStore } from "./gateway/keyStore.js";
import { JsonlAuditSink } from "./audit/auditSink.js";
import { JsonKnowledgeStore } from "./store/jsonKnowledgeStore.js";

async function main(): Promise<void> {
  const port = Number(process.env.PORT ?? "7070");
  const keysFile = process.env.CUSTODIAN_KEYS_FILE ?? "data/keys.json";
  const dataFile = process.env.CUSTODIAN_DATA_FILE ?? "data/seed/knowledge.json";
  const auditFile = process.env.CUSTODIAN_AUDIT_FILE ?? "data/audit.jsonl";

  const knowledgeStore = await JsonKnowledgeStore.open(dataFile);
  const gateway = createGateway({
    keyStore: new FileKeyStore(keysFile),
    auditSink: new JsonlAuditSink(auditFile),
    knowledgeStore,
  });

  gateway.listen(port, () => {
    console.log(`custodian-mcp gateway listening on http://localhost:${port}`);
    console.log(`  MCP endpoint : http://localhost:${port}/mcp  (Authorization: Bearer ak_live_…)`);
    console.log(`  health check : http://localhost:${port}/healthz`);
    console.log(`  key store    : ${keysFile} (SHA-256 hashes only; run 'npm run keys' to mint)`);
    console.log(`  knowledge    : ${dataFile} (run 'npm run seed' for the synthetic corpus)`);
    console.log(`  audit log    : ${auditFile} (JSONL, every allow and deny)`);
  });
}

main().catch((error: unknown) => {
  console.error("failed to start custodian-mcp gateway:", error);
  process.exit(1);
});
