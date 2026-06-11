export const KNOWLEDGE_KINDS = ["note", "decision", "lesson"] as const;

export type KnowledgeKind = (typeof KNOWLEDGE_KINDS)[number];

export interface KnowledgeEntryInput {
  tenant: string;
  title: string;
  body: string;
  kind: KnowledgeKind;
  tags: string[];
}

export interface KnowledgeEntry extends KnowledgeEntryInput {
  id: string;
  createdAt: string;
}

export interface SearchHit {
  entry: KnowledgeEntry;
  score: number;
}

export interface TenantStats {
  tenant: string;
  total: number;
  byKind: Record<KnowledgeKind, number>;
  latestCreatedAt: string | null;
}

/**
 * Port: the governed knowledge store.
 *
 * Every method takes an explicit tenant scope and MUST only ever return (or
 * write) entries inside that scope. The tool envelope computes the scope from
 * the principal's allow-list before any of these are called; the store
 * filtering is the second, defence-in-depth layer.
 */
export interface KnowledgeStore {
  search(tenants: readonly string[], query: string, limit: number): Promise<SearchHit[]>;
  capture(input: KnowledgeEntryInput): Promise<KnowledgeEntry>;
  recent(tenants: readonly string[], limit: number): Promise<KnowledgeEntry[]>;
  stats(tenants: readonly string[]): Promise<TenantStats[]>;
}
