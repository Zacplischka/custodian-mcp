import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { rankBm25, tokenize } from "../src/store/score.js";
import { JsonKnowledgeStore } from "../src/store/jsonKnowledgeStore.js";
import { SYNTHETIC_TENANTS, syntheticSeedEntries } from "../src/seed/syntheticData.js";
import type { KnowledgeEntry } from "../src/store/knowledgeStore.js";

function entry(overrides: Partial<KnowledgeEntry> & { id: string; tenant: string }): KnowledgeEntry {
  return {
    title: "title",
    body: "body",
    kind: "note",
    tags: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("tokenize", () => {
  it("lowercases, splits on non-alphanumerics, drops single chars", () => {
    expect(tokenize("Retention-Dashboard review! A 2x")).toEqual([
      "retention",
      "dashboard",
      "review",
      "2x",
    ]);
  });
});

describe("rankBm25", () => {
  const docs = [
    { id: "a", text: "retention dashboard weekly review retention" },
    { id: "b", text: "retention notes for the quarter" },
    { id: "c", text: "supplier scorecard fields and risk" },
  ];

  it("ranks documents with more query-term mass higher", () => {
    const ranked = rankBm25(docs, "retention dashboard");
    expect(ranked[0]?.id).toBe("a");
    expect(ranked.map((r) => r.id)).not.toContain("c");
  });

  it("is deterministic across calls", () => {
    expect(rankBm25(docs, "retention")).toEqual(rankBm25(docs, "retention"));
  });

  it("weights rare terms above common ones", () => {
    const corpus = [
      { id: "common1", text: "alpha alpha beta" },
      { id: "common2", text: "alpha gamma" },
      { id: "rare", text: "alpha zeta" },
    ];
    // "zeta" appears in 1/3 docs, "alpha" in all 3 → zeta carries more idf.
    const ranked = rankBm25(corpus, "zeta");
    expect(ranked).toHaveLength(1);
    expect(ranked[0]?.id).toBe("rare");
  });

  it("breaks score ties deterministically by id", () => {
    const tied = [
      { id: "zz", text: "omega point" },
      { id: "aa", text: "omega point" },
    ];
    expect(rankBm25(tied, "omega").map((r) => r.id)).toEqual(["aa", "zz"]);
  });

  it("returns empty for empty queries or corpora", () => {
    expect(rankBm25([], "anything")).toEqual([]);
    expect(rankBm25(docs, "??!")).toEqual([]);
  });
});

describe("JsonKnowledgeStore", () => {
  it("search only consults entries in the given tenant scope", async () => {
    const store = JsonKnowledgeStore.inMemory([
      entry({ id: "1", tenant: "acme", body: "retention plan" }),
      entry({ id: "2", tenant: "globex", body: "retention plan" }),
    ]);
    const hits = await store.search(["acme"], "retention", 10);
    expect(hits.map((h) => h.entry.tenant)).toEqual(["acme"]);
  });

  it("capture assigns id and createdAt and the entry becomes searchable", async () => {
    const now = () => new Date("2026-06-02T12:00:00Z");
    const store = JsonKnowledgeStore.inMemory([], { now });
    const captured = await store.capture({
      tenant: "acme",
      title: "Quokka habitat notes",
      body: "A very distinctive synthetic marker phrase: quokka.",
      kind: "lesson",
      tags: ["synthetic"],
    });
    expect(captured.id).toMatch(/^kn_/);
    expect(captured.createdAt).toBe("2026-06-02T12:00:00.000Z");

    const hits = await store.search(["acme"], "quokka", 10);
    expect(hits.map((h) => h.entry.id)).toEqual([captured.id]);
  });

  it("recent returns newest first within scope", async () => {
    const store = JsonKnowledgeStore.inMemory([
      entry({ id: "old", tenant: "acme", createdAt: "2026-01-01T00:00:00.000Z" }),
      entry({ id: "new", tenant: "acme", createdAt: "2026-02-01T00:00:00.000Z" }),
      entry({ id: "other", tenant: "globex", createdAt: "2026-03-01T00:00:00.000Z" }),
    ]);
    const recent = await store.recent(["acme"], 10);
    expect(recent.map((e) => e.id)).toEqual(["new", "old"]);
  });

  it("stats counts by kind per tenant and respects scope", async () => {
    const store = JsonKnowledgeStore.inMemory([
      entry({ id: "1", tenant: "acme", kind: "note" }),
      entry({ id: "2", tenant: "acme", kind: "decision", createdAt: "2026-05-01T00:00:00.000Z" }),
      entry({ id: "3", tenant: "globex", kind: "lesson" }),
    ]);
    const stats = await store.stats(["acme"]);
    expect(stats).toEqual([
      {
        tenant: "acme",
        total: 2,
        byKind: { note: 1, decision: 1, lesson: 0 },
        latestCreatedAt: "2026-05-01T00:00:00.000Z",
      },
    ]);
  });

  it("persists captures to its JSON file and reloads them (round-trip)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "custodian-store-"));
    const filePath = join(dir, "knowledge.json");

    const first = await JsonKnowledgeStore.open(filePath); // missing file → empty
    await first.capture({
      tenant: "acme",
      title: "Round trip",
      body: "persisted synthetic entry",
      kind: "note",
      tags: [],
    });

    const reopened = await JsonKnowledgeStore.open(filePath);
    const recent = await reopened.recent(["acme"], 10);
    expect(recent).toHaveLength(1);
    expect(recent[0]?.title).toBe("Round trip");
  });
});

describe("synthetic seed corpus", () => {
  it("is deterministic and covers exactly the three fictional tenants", () => {
    const a = syntheticSeedEntries();
    const b = syntheticSeedEntries();
    expect(a).toEqual(b);
    expect(new Set(a.map((e) => e.tenant))).toEqual(new Set(SYNTHETIC_TENANTS));
    expect(a.length).toBeGreaterThanOrEqual(15);
  });

  it("every entry is tagged synthetic and flagged as demo data in the body", () => {
    for (const e of syntheticSeedEntries()) {
      expect(e.tags).toContain("synthetic");
      expect(e.body).toMatch(/^Synthetic demo data/);
    }
  });

  it("every tenant has a 'retention' entry so cross-tenant leaks are detectable", () => {
    const entries = syntheticSeedEntries();
    for (const tenant of SYNTHETIC_TENANTS) {
      const hits = entries.filter(
        (e) => e.tenant === tenant && `${e.title} ${e.body}`.toLowerCase().includes("retention"),
      );
      expect(hits.length).toBeGreaterThanOrEqual(1);
    }
  });
});
