import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { z } from "zod";
import { rankBm25 } from "./score.js";
import {
  KNOWLEDGE_KINDS,
  type KnowledgeEntry,
  type KnowledgeEntryInput,
  type KnowledgeStore,
  type SearchHit,
  type TenantStats,
} from "./knowledgeStore.js";

const entrySchema = z.object({
  id: z.string().min(1),
  tenant: z.string().min(1),
  title: z.string().min(1),
  body: z.string().min(1),
  kind: z.enum(KNOWLEDGE_KINDS),
  tags: z.array(z.string()),
  createdAt: z.string().min(1),
});

const knowledgeFileSchema = z.object({
  entries: z.array(entrySchema),
});

export type KnowledgeFile = z.infer<typeof knowledgeFileSchema>;

interface StoreOptions {
  now?: () => Date;
}

/**
 * In-memory knowledge store with optional JSON-file persistence.
 *
 * - `JsonKnowledgeStore.inMemory(...)` — pure in-memory, for tests/fakes.
 * - `JsonKnowledgeStore.open(path)`   — loads the file if present (missing
 *   file starts empty) and persists every capture back to it.
 */
export class JsonKnowledgeStore implements KnowledgeStore {
  private persistQueue: Promise<void> = Promise.resolve();

  private constructor(
    private readonly entries: KnowledgeEntry[],
    private readonly filePath: string | undefined,
    private readonly now: () => Date,
  ) {}

  static inMemory(entries: KnowledgeEntry[] = [], options: StoreOptions = {}): JsonKnowledgeStore {
    return new JsonKnowledgeStore([...entries], undefined, options.now ?? (() => new Date()));
  }

  static async open(filePath: string, options: StoreOptions = {}): Promise<JsonKnowledgeStore> {
    const now = options.now ?? (() => new Date());
    let raw: string;
    try {
      raw = await readFile(filePath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return new JsonKnowledgeStore([], filePath, now);
      }
      throw new Error(`cannot read knowledge file at ${filePath}`, { cause: error });
    }
    const parsed = knowledgeFileSchema.parse(JSON.parse(raw));
    return new JsonKnowledgeStore(parsed.entries, filePath, now);
  }

  search(tenants: readonly string[], query: string, limit: number): Promise<SearchHit[]> {
    const inScope = this.entries.filter((entry) => tenants.includes(entry.tenant));
    const ranked = rankBm25(
      inScope.map((entry) => ({
        id: entry.id,
        text: `${entry.title} ${entry.body} ${entry.tags.join(" ")}`,
      })),
      query,
    );
    const byId = new Map(inScope.map((entry) => [entry.id, entry]));
    const hits = ranked.slice(0, limit).flatMap((scored): SearchHit[] => {
      const entry = byId.get(scored.id);
      return entry ? [{ entry: cloneEntry(entry), score: scored.score }] : [];
    });
    return Promise.resolve(hits);
  }

  async capture(input: KnowledgeEntryInput): Promise<KnowledgeEntry> {
    const entry: KnowledgeEntry = {
      id: `kn_${randomUUID()}`,
      createdAt: this.now().toISOString(),
      tenant: input.tenant,
      title: input.title,
      body: input.body,
      kind: input.kind,
      tags: [...input.tags],
    };
    this.entries.push(entry);
    await this.persist();
    return cloneEntry(entry);
  }

  recent(tenants: readonly string[], limit: number): Promise<KnowledgeEntry[]> {
    const inScope = this.entries
      .filter((entry) => tenants.includes(entry.tenant))
      .sort((a, z) => z.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(z.id))
      .slice(0, limit)
      .map(cloneEntry);
    return Promise.resolve(inScope);
  }

  stats(tenants: readonly string[]): Promise<TenantStats[]> {
    const result = tenants.map((tenant): TenantStats => {
      const inTenant = this.entries.filter((entry) => entry.tenant === tenant);
      const byKind: TenantStats["byKind"] = { note: 0, decision: 0, lesson: 0 };
      let latest: string | null = null;
      for (const entry of inTenant) {
        byKind[entry.kind] += 1;
        if (latest === null || entry.createdAt > latest) {
          latest = entry.createdAt;
        }
      }
      return { tenant, total: inTenant.length, byKind, latestCreatedAt: latest };
    });
    return Promise.resolve(result);
  }

  private persist(): Promise<void> {
    if (this.filePath === undefined) {
      return Promise.resolve();
    }
    const filePath = this.filePath;
    const snapshot = `${JSON.stringify({ entries: this.entries }, null, 2)}\n`;
    this.persistQueue = this.persistQueue.then(async () => {
      await mkdir(dirname(filePath), { recursive: true });
      await writeFile(filePath, snapshot, "utf8");
    });
    return this.persistQueue;
  }
}

function cloneEntry(entry: KnowledgeEntry): KnowledgeEntry {
  return { ...entry, tags: [...entry.tags] };
}
