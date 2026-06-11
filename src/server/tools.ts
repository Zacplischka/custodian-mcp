import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { registerGovernedTool } from "./envelope.js";
import { KNOWLEDGE_KINDS, type KnowledgeStore } from "../store/knowledgeStore.js";
import type { AuditSink } from "../audit/auditSink.js";
import type { Principal } from "../gateway/principal.js";

export interface ServerContext {
  principal: Principal;
  store: KnowledgeStore;
  audit: AuditSink;
  now?: () => Date;
}

const tenantsArg = z
  .array(z.string().min(1))
  .min(1)
  .max(10)
  .optional()
  .describe(
    "Tenants to scope this call to. Omit to use every tenant your agent key is allowed. " +
      "Requesting a tenant outside your key's allow-list is a structured, audited denial.",
  );

const SNIPPET_LENGTH = 240;

function snippet(body: string): string {
  return body.length > SNIPPET_LENGTH ? `${body.slice(0, SNIPPET_LENGTH)}…` : body;
}

/**
 * The four governed knowledge tools. Every one of them goes through the same
 * envelope (parse → authorize → handle); none of them contains its own
 * authorization code.
 */
export function registerGovernedTools(server: McpServer, ctx: ServerContext): void {
  const { store } = ctx;

  registerGovernedTool(server, ctx, {
    name: "search_knowledge",
    title: "Search knowledge",
    description:
      "Search the governed knowledge base with deterministic keyword (BM25-style) scoring. " +
      "Results are strictly limited to tenants on your agent key's allow-list. " +
      "Args: query (string), tenants (optional string[]), limit (1-50, default 10). " +
      "Returns { query, scope, count, results[] } where each result has id, tenant, kind, " +
      "title, snippet, tags, createdAt and score.",
    shape: {
      query: z.string().min(1).max(500).describe("Keyword query, e.g. 'retention dashboard'."),
      tenants: tenantsArg,
      limit: z.number().int().min(1).max(50).default(10).describe("Maximum results."),
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    access: { mode: "read", requestedTenants: (args) => args.tenants },
    handler: async (args, scope) => {
      const hits = await store.search(scope, args.query, args.limit);
      return {
        query: args.query,
        scope: [...scope],
        count: hits.length,
        results: hits.map((hit) => ({
          id: hit.entry.id,
          tenant: hit.entry.tenant,
          kind: hit.entry.kind,
          title: hit.entry.title,
          snippet: snippet(hit.entry.body),
          tags: hit.entry.tags,
          createdAt: hit.entry.createdAt,
          score: Number(hit.score.toFixed(4)),
        })),
      };
    },
  });

  registerGovernedTool(server, ctx, {
    name: "capture_knowledge",
    title: "Capture knowledge",
    description:
      "Write a new knowledge entry (note, decision, or lesson) into one tenant's memory. " +
      "The target tenant must be on your agent key's allow-list; out-of-scope writes are " +
      "denied with a structured error and an audit row. " +
      "Args: tenant (string), title, body, kind ('note'|'decision'|'lesson', default 'note'), " +
      "tags (string[], optional). Returns { captured } with the stored entry.",
    shape: {
      tenant: z.string().min(1).describe("Target tenant, e.g. 'acme'."),
      title: z.string().min(1).max(200).describe("Short title."),
      body: z.string().min(1).max(8000).describe("The knowledge itself."),
      kind: z.enum(KNOWLEDGE_KINDS).default("note").describe("Entry kind."),
      tags: z.array(z.string().min(1)).max(10).default([]).describe("Optional tags."),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    access: { mode: "write", targetTenant: (args) => args.tenant },
    handler: async (args, scope) => {
      const tenant = scope[0];
      if (tenant === undefined) {
        throw new Error("empty tenant scope after authorization — refusing to write");
      }
      const captured = await store.capture({
        tenant,
        title: args.title,
        body: args.body,
        kind: args.kind,
        tags: args.tags,
      });
      return { captured };
    },
  });

  registerGovernedTool(server, ctx, {
    name: "browse_recent",
    title: "Browse recent knowledge",
    description:
      "List the most recently captured knowledge entries across the tenants you may read. " +
      "Args: tenants (optional string[]), limit (1-50, default 10). " +
      "Returns { scope, count, entries[] } sorted newest first.",
    shape: {
      tenants: tenantsArg,
      limit: z.number().int().min(1).max(50).default(10).describe("Maximum entries."),
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    access: { mode: "read", requestedTenants: (args) => args.tenants },
    handler: async (args, scope) => {
      const entries = await store.recent(scope, args.limit);
      return { scope: [...scope], count: entries.length, entries };
    },
  });

  registerGovernedTool(server, ctx, {
    name: "knowledge_stats",
    title: "Knowledge stats",
    description:
      "Per-tenant counts (total and by kind) plus the latest capture timestamp, for the " +
      "tenants you may read. Args: tenants (optional string[]). " +
      "Returns { scope, tenants[] }.",
    shape: {
      tenants: tenantsArg,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    access: { mode: "read", requestedTenants: (args) => args.tenants },
    handler: async (_args, scope) => {
      const tenants = await store.stats(scope);
      return { scope: [...scope], tenants };
    },
  });
}
