# ADR 0004 — Keyword (BM25-style) search instead of embeddings

Status: accepted

## Context

The production pattern this repo demonstrates uses vector embeddings and a
knowledge graph for retrieval. This demo's purpose is the *governance* half —
who may read or write which tenant's memory — not retrieval quality.

## Decision

`search_knowledge` uses deterministic BM25-style keyword scoring
(`src/store/score.ts`): tokenize, score with classic tf/idf saturation and
length normalization, deterministic tie-break by id.

Honestly stated trade-off:

- **What we give up**: semantic recall. "Customer churn" will not match a
  note that only says "retention risk".
- **What we get**: zero cost, zero network calls, fully offline, and
  bit-for-bit reproducible ranking — which makes the isolation and audit
  tests exact rather than probabilistic.

`KnowledgeStore` is a port; a vector-backed adapter could replace the
implementation without touching the gateway, envelope, or tools. That seam —
not the scoring function — is the part that mirrors the production design.

## Consequences

- The demo runs anywhere `npm install` runs, with no API keys.
- Search quality is intentionally modest and documented as such in the
  README's limitations section.
