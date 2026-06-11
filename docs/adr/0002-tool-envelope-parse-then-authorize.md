# ADR 0002 — Tool Envelope: parse-then-authorize as a single code path

Status: accepted

## Context

When every tool implements its own validation and authorization, the checks
drift: one tool validates after authorizing, another forgets the tenant check
on a new parameter, a third returns unstructured errors. Authorization bugs
in multi-tenant systems are exactly this kind of drift.

## Decision

Every tool registers through one adapter, the Tool Envelope
(`src/server/envelope.ts`), which fixes the order structurally:

1. **Parse**: zod-parse the arguments with a strict schema. On failure,
   return a structured `invalid_arguments` error. The authorizer and handler
   are never reached.
2. **Authorize**: resolve the tenant scope from the principal's allow-list
   (ADR 0003). Denial returns a structured `tenant_out_of_scope` error and
   writes a deny audit row; the handler is never reached.
3. **Handle**: only now does business logic run, and it receives the
   *granted* scope — not the raw requested tenants.

Tools declare `shape` (zod), `access` (read/write tenant derivation) and a
`handler`. There is no way to register a governed tool that skips the
envelope short of editing the envelope itself.

## Consequences

- One code path means no per-tool auth drift; the ordering is provable with
  unit tests (arguments that are simultaneously invalid *and* out-of-scope
  must report `invalid_arguments`, demonstrating parse ran first).
- Handlers stay small and contain zero security code.
- Both allow and deny authorization decisions are audited identically for all
  tools.
