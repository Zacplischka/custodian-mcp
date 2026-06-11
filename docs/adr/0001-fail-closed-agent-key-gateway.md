# ADR 0001 — Fail-closed agent-key gateway in front of the MCP server

Status: accepted

## Context

Agent memory is sensitive by construction: it accumulates what agents learned
about each tenant. The MCP server must therefore never see a request whose
identity has not been verified, and an infrastructure failure must never
widen access.

## Decision

A plain `node:http` gateway fronts the MCP server and is the only deployable
surface. Per request it:

1. strips any inbound `x-custodian-principal` header (and writes a `flag`
   audit row) — clients can never assert their own identity;
2. authenticates the bearer token by SHA-256 hash lookup in the key store
   (the store holds hashes only, plus tenant allow-list, revoked flag and
   optional expiry);
3. maps every failure onto a structured 401 reason matrix
   (`missing_token | malformed_token | unknown_key | revoked_key | expired_key`);
4. returns **503 when the key store is unavailable or unreadable** — the
   fail-closed rule: a broken key store denies everyone rather than admitting
   anyone;
5. deletes the raw `Authorization` header and stamps the verified principal
   inward, then hands off to a per-request, stateless MCP server instance.

Every decision — allow and deny, always with a reason — is appended to an
injected `AuditSink` (JSONL file in production wiring, in-memory in tests).

## Consequences

- The MCP layer can trust `Principal` unconditionally; it contains no
  authentication code at all.
- A leaked key file is not a credential leak (hashes only).
- The 401 matrix and 503 behaviour are black-box testable over real HTTP,
  which the authz harness test does.
- The stdio entrypoint deliberately bypasses the gateway and is documented as
  dev-only, single-tenant, local.
