# ADR 0003 — Tenant isolation via allow-list intersection

Status: accepted

## Context

A key may be scoped to one or several tenants. Reads may want to span several
of them; writes always target exactly one. The failure mode to design against
is silent widening: a request that quietly returns (or stores) another
tenant's data.

## Decision

The principal carries the key's tenant allow-list, and scope resolution is a
pure function (`resolveTenantScope`):

- **Reads**: if the caller names tenants, every named tenant must be on the
  allow-list — naming any out-of-scope tenant is a structured deny (with an
  audit row), not a silent narrowing. If the caller names none, the scope is
  the full allow-list.
- **Writes**: the single target tenant must be on the allow-list, else deny.

The knowledge store applies the same scope filter again on every query
(defence in depth): even a hypothetical envelope bug cannot make the store
return rows outside the scope it was handed.

Denying mixed requests (allowed + forbidden tenant) instead of intersecting
them silently is deliberate: an agent that asks for a tenant it cannot read
should learn that loudly, and the audit log should show it.

## Consequences

- Cross-tenant access is testable as a matrix: every (key-scope × requested
  tenant × tool) combination has a defined allow/deny outcome, which the
  isolation and harness suites assert.
- Two enforcement layers (envelope scope + store filter) must both fail for a
  leak to occur.
