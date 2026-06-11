/**
 * Deterministic BM25-style keyword scoring.
 *
 * Deliberately not embeddings: this demo trades recall for zero cost, zero
 * network calls, and bit-for-bit reproducible test assertions. See
 * docs/adr/0004-keyword-search-instead-of-embeddings.md.
 */

export interface RankableDoc {
  id: string;
  text: string;
}

export interface ScoredDoc {
  id: string;
  score: number;
}

export interface Bm25Options {
  k1?: number;
  b?: number;
}

export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/u)
    .filter((t) => t.length >= 2);
}

/**
 * Rank documents against a query with BM25 (k1/b tunable). Only documents
 * with a positive score are returned, sorted by score descending with a
 * deterministic id tie-break.
 */
export function rankBm25(
  docs: readonly RankableDoc[],
  query: string,
  options: Bm25Options = {},
): ScoredDoc[] {
  const k1 = options.k1 ?? 1.5;
  const b = options.b ?? 0.75;

  const queryTerms = [...new Set(tokenize(query))];
  if (queryTerms.length === 0 || docs.length === 0) {
    return [];
  }

  const docTokens = docs.map((d) => tokenize(d.text));
  const totalLength = docTokens.reduce((sum, tokens) => sum + tokens.length, 0);
  const avgLength = totalLength / docs.length || 1;

  const documentFrequency = new Map<string, number>();
  for (const term of queryTerms) {
    let n = 0;
    for (const tokens of docTokens) {
      if (tokens.includes(term)) n += 1;
    }
    documentFrequency.set(term, n);
  }

  const scored: ScoredDoc[] = [];
  docs.forEach((doc, index) => {
    const tokens = docTokens[index] ?? [];
    const termCounts = new Map<string, number>();
    for (const token of tokens) {
      termCounts.set(token, (termCounts.get(token) ?? 0) + 1);
    }

    let score = 0;
    for (const term of queryTerms) {
      const n = documentFrequency.get(term) ?? 0;
      const tf = termCounts.get(term) ?? 0;
      if (n === 0 || tf === 0) continue;
      const idf = Math.log(1 + (docs.length - n + 0.5) / (n + 0.5));
      const norm = tf + k1 * (1 - b + b * (tokens.length / avgLength));
      score += idf * ((tf * (k1 + 1)) / norm);
    }

    if (score > 0) {
      scored.push({ id: doc.id, score });
    }
  });

  scored.sort((a, z) => z.score - a.score || a.id.localeCompare(z.id));
  return scored;
}
