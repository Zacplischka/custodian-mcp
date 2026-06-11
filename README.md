# custodian-mcp

A **governed agent-memory MCP server**: fail-closed authentication, strict
multi-tenant isolation, and audited authorization — on synthetic data.

> **What this is, honestly:** This is a standalone demonstration on synthetic
> data of architecture patterns from a production multi-tenant
> agent-knowledge platform I built. It is not that system and contains none
> of its code or data. The three tenants (acme, globex, initech) are
> fictional, every knowledge entry is invented, and this repo makes no claims
> about production usage of itself. The production system's architecture is
> written up as a case study: <https://zacplischka.dev/work/clarence>.

## Why governed memory

A vector database stores facts — it cannot tell you which version is true,
and it certainly cannot tell you *who is allowed to know*. As soon as agents
share a memory across clients or teams, the hard problem stops being
retrieval and becomes governance: **who may read or write which tenant's
memory, and can you prove it afterwards?**

This repo demonstrates that governance half, end to end and offline:

- a **fail-closed agent-key gateway** in front of the MCP server,
- a **tool envelope** that makes parse-then-authorize a single structural
  code path for every tool,
- **tenant isolation by allow-list intersection**, enforced twice,
- an **append-only audit log** of every allow *and* deny, with reasons,
- and a real-HTTP test harness that proves all of the above.

## Architecture

```
        Authorization: Bearer ak_live_…        (raw token never crosses the gateway)
agent ─────────────────────────────► ┌───────────────────────────────┐
(Claude Code / any MCP client)       │  agent-key gateway (node:http)│
                                     │  • strip + flag any forged    │──► 401 {reason}
                                     │    x-custodian-principal      │      missing_token | malformed_token
                                     │  • SHA-256 lookup in key      │      unknown_key | revoked_key | expired_key
                                     │    store (hashes only)        │──► 503 if key store unreadable
                                     │  • drop raw Authorization     │      (fail closed — never anonymous)
                                     │  • stamp verified principal   │
                                     └──────────────┬────────────────┘            ┌──────────────────┐
                                                    │ Principal {keyId, tenants}  │  audit log       │
                                                    ▼                             │  (JSONL via      │
                                     ┌───────────────────────────────┐            │  AuditSink port) │
                                     │  MCP server (Streamable HTTP, │───────────►│  every allow AND │
                                     │  stateless, per-request)      │  rows      │  deny, w/ reason │
                                     │  Tool Envelope, fixed order:  │            └──────────────────┘
                                     │   1. zod-parse arguments      │
                                     │   2. tenant authorization     │──► structured deny {tenant_out_of_scope}
                                     │   3. handler (granted scope)  │
                                     └──────────────┬────────────────┘
                                                    │ granted tenant scope
                                                    ▼
                                     ┌───────────────────────────────┐
                                     │  knowledge store (port)       │
                                     │  in-memory + JSON file        │
                                     │  BM25-style keyword search    │
                                     │  (re-filters by scope: 2nd    │
                                     │   isolation layer)            │
                                     └───────────────────────────────┘
```

Tools: `search_knowledge`, `capture_knowledge`, `browse_recent`,
`knowledge_stats` — all registered through the same envelope.

## Quickstart

Requires Node >= 20. Everything runs offline; there are no API keys and no
network calls to paid services.

```bash
npm install
npm run seed     # generate the synthetic corpus (3 fictional tenants)
npm run keys     # mint demo agent keys — RAW TOKENS PRINT ONCE, hashes stored
npm start        # gateway + MCP server on http://localhost:7070/mcp
```

Then connect Claude Code (or any MCP client) with one of the printed tokens:

```bash
claude mcp add --transport http custodian http://localhost:7070/mcp \
  --header "Authorization: Bearer ak_live_…"
```

or in an MCP config file:

```json
{
  "mcpServers": {
    "custodian": {
      "type": "http",
      "url": "http://localhost:7070/mcp",
      "headers": { "Authorization": "Bearer ak_live_…" }
    }
  }
}
```

Run the tests (includes the real-HTTP authz harness):

```bash
npm test
npm run typecheck
```

Local single-tenant dev without the gateway (dev-only; no authentication on
this path, tenant via `CUSTODIAN_TENANT`, default `acme`):

```bash
npm run dev:stdio
```

## Security model

- **Fail-closed gateway.** Authentication happens before any MCP handling.
  If the key store is unavailable or unreadable, the gateway returns 503 —
  it never falls back to anonymous access.
- **Hash-only key storage.** Tokens look like `ak_live_<random>`; the key
  store keeps only SHA-256 hashes plus tenant allow-list, revoked flag and
  optional expiry. A leaked key file contains nothing replayable. Raw tokens
  are printed once at mint time and never persisted or audited.
- **Structured 401 reason matrix.** `missing_token`, `malformed_token`,
  `unknown_key`, `revoked_key`, `expired_key` — in the response body and in
  the audit log.
- **Principal-forgery defence.** The gateway deletes any inbound
  `x-custodian-principal` header (and writes a `flag` audit row) before
  authenticating, then stamps the verified principal itself. The raw
  `Authorization` header is dropped at the gateway; nothing inward of it ever
  sees a token.
- **One authorization code path.** Every tool goes through the Tool Envelope:
  zod-parse, then tenant authorization against the key's allow-list, then —
  and only then — the handler, which receives the *granted* scope. Reads that
  name an out-of-scope tenant are denied loudly, not silently narrowed;
  writes must target an allowed tenant. The store re-filters by scope as a
  second layer.
- **Audited everything.** Every authentication and authorization decision —
  allow and deny — appends one JSONL row with a reason. The test suite
  asserts exact row counts for scripted sequences and that raw tokens never
  appear in audit rows.

The authz harness (`test/harness.test.ts`) boots the real gateway and MCP
server on an ephemeral port and proves the 401 matrix, the 503 fail-closed
path, forgery defence, the cross-tenant denial matrix, and audit accounting
over real HTTP with a real MCP client.

## Repository layout

```
src/gateway/    fail-closed agent-key gateway, key store, token hashing, authentication
src/server/     MCP server, Tool Envelope, governed tools, HTTP + stdio entrypoints
src/store/      KnowledgeStore port, JSON-file/in-memory adapter, BM25-style scoring
src/audit/      AuditSink port, JSONL + in-memory sinks
src/seed/       deterministic synthetic corpus for the three fictional tenants
src/cli/        `npm run seed` and `npm run keys`
docs/adr/       four short ADRs documenting the decisions above
test/           vitest suite: auth matrix, envelope ordering, isolation matrix,
                store behaviour, audit sink, real-HTTP authz harness
```

## Limitations (on purpose, and otherwise)

- **Keyword search, not embeddings.** The production pattern this mirrors
  uses vector embeddings and a knowledge graph; this demo uses deterministic
  BM25-style scoring so it stays free, offline, and exactly testable
  (ADR 0004). Semantic recall is accordingly modest.
- **Demo-scale persistence.** JSON files, re-read/rewritten whole; no
  concurrency control across processes, no migrations, no backups.
- **No TLS, no rate limiting, no key rotation ceremony.** The gateway
  demonstrates authentication, isolation and audit — it is not a hardened
  internet-facing deployment.
- **Stdio path is unauthenticated by design** and documented as local
  dev-only.
- **Synthetic data only.** Nothing here derives from any real client or
  production system.

## License

MIT — Zac Plischka <zacplischka@gmail.com>
