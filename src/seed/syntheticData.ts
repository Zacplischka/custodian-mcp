import type { KnowledgeEntry, KnowledgeKind } from "../store/knowledgeStore.js";

/**
 * Synthetic seed corpus for three FICTIONAL tenants. Every entry is invented
 * for this demo; none of it describes a real client, project, or system.
 * The shared "retention" theme across tenants exists on purpose: it makes a
 * cross-tenant leak detectable by tests (a search for "retention" with an
 * acme-scoped key must never surface globex or initech rows).
 */
export const SYNTHETIC_TENANTS = ["acme", "globex", "initech"] as const;

interface SeedSpec {
  kind: KnowledgeKind;
  title: string;
  body: string;
  tags: string[];
}

const SEED_SPECS: Record<(typeof SYNTHETIC_TENANTS)[number], SeedSpec[]> = {
  acme: [
    {
      kind: "note",
      title: "Weekly retention dashboard review cadence",
      body: "Synthetic demo data. The fictional Acme team reviews the customer retention dashboard every Tuesday and logs one follow-up action per segment that moved more than two points.",
      tags: ["synthetic", "retention", "dashboard"],
    },
    {
      kind: "decision",
      title: "Adopt dual-control approval for warranty refunds",
      body: "Synthetic demo data. Decided that any fictional warranty refund above the agreed threshold needs two named approvers, recorded in the ticket before payout.",
      tags: ["synthetic", "controls"],
    },
    {
      kind: "lesson",
      title: "Pilot onboarding cohort needed a sandbox tenant",
      body: "Synthetic demo data. Lesson from the fictional onboarding pilot: new analysts learn faster with a disposable sandbox tenant than with read-only access to shared data.",
      tags: ["synthetic", "onboarding"],
    },
    {
      kind: "note",
      title: "Sensor calibration playbook draft",
      body: "Synthetic demo data. Draft playbook for calibrating the fictional line sensors: capture a baseline, run the drift check, record both readings before adjusting.",
      tags: ["synthetic", "playbook"],
    },
    {
      kind: "decision",
      title: "Standardise incident postmortems on a five-day clock",
      body: "Synthetic demo data. Postmortems for fictional incidents are due within five working days, blameless, with one owner per action item.",
      tags: ["synthetic", "process"],
    },
    {
      kind: "lesson",
      title: "Forecast model handover requires a data dictionary",
      body: "Synthetic demo data. Handover of the fictional demand forecast stalled until a plain-language data dictionary accompanied the notebook.",
      tags: ["synthetic", "handover"],
    },
  ],
  globex: [
    {
      kind: "note",
      title: "Retention churn signals worth tracking",
      body: "Synthetic demo data. Candidate churn signals for the fictional Globex renewal book: login frequency drop, unanswered QBR invites, and support ticket sentiment.",
      tags: ["synthetic", "retention", "churn"],
    },
    {
      kind: "decision",
      title: "Choose managed queue over self-hosted broker",
      body: "Synthetic demo data. For the fictional integration layer, a managed queue wins on operational load; revisit only if egress costs double.",
      tags: ["synthetic", "infrastructure"],
    },
    {
      kind: "lesson",
      title: "Workshop pre-reads doubled decision speed",
      body: "Synthetic demo data. Sending a one-page pre-read two days before the fictional architecture workshop halved the meeting time to a decision.",
      tags: ["synthetic", "facilitation"],
    },
    {
      kind: "note",
      title: "Supplier scorecard fields",
      body: "Synthetic demo data. Proposed fields for the fictional supplier scorecard: on-time rate, defect rate, responsiveness, and a free-text risk note.",
      tags: ["synthetic", "scorecard"],
    },
    {
      kind: "decision",
      title: "Freeze schema changes during quarter close",
      body: "Synthetic demo data. No schema migrations on the fictional finance warehouse during the last five business days of a quarter.",
      tags: ["synthetic", "data"],
    },
    {
      kind: "lesson",
      title: "Shadow deploys caught a silent failure",
      body: "Synthetic demo data. Running the fictional pricing service in shadow mode for a week surfaced a rounding bug no test had caught.",
      tags: ["synthetic", "deployment"],
    },
  ],
  initech: [
    {
      kind: "note",
      title: "Retention offer matrix for renewals",
      body: "Synthetic demo data. The fictional Initech renewal desk keeps a three-by-three offer matrix: tenure band by usage band, one approved offer per cell.",
      tags: ["synthetic", "retention", "renewals"],
    },
    {
      kind: "decision",
      title: "Consolidate three reporting tools into one",
      body: "Synthetic demo data. Decided to retire two of the three fictional reporting tools after the overlap audit; migration owners named per dashboard.",
      tags: ["synthetic", "reporting"],
    },
    {
      kind: "lesson",
      title: "TPS report automation saved four hours weekly",
      body: "Synthetic demo data. Automating the fictional TPS report freed roughly half a day a week; the cover sheet is now generated too.",
      tags: ["synthetic", "automation"],
    },
    {
      kind: "note",
      title: "Migration runbook open questions",
      body: "Synthetic demo data. Open questions for the fictional ledger migration: cutover window, rollback rehearsal date, and who signs off the reconciliation.",
      tags: ["synthetic", "migration"],
    },
    {
      kind: "decision",
      title: "Adopt feature flags for client-facing changes",
      body: "Synthetic demo data. Every client-facing change in the fictional portal ships behind a flag with a documented kill switch.",
      tags: ["synthetic", "release"],
    },
    {
      kind: "lesson",
      title: "Stakeholder demo every Friday kept scope honest",
      body: "Synthetic demo data. A standing Friday demo for the fictional steering group prevented two weeks of building the wrong report.",
      tags: ["synthetic", "delivery"],
    },
  ],
};

/**
 * Deterministic synthetic corpus: fixed ids, fixed timestamps, no randomness.
 * Two calls return deeply equal data.
 */
export function syntheticSeedEntries(): KnowledgeEntry[] {
  const entries: KnowledgeEntry[] = [];
  SYNTHETIC_TENANTS.forEach((tenant, tenantIndex) => {
    const specs = SEED_SPECS[tenant];
    specs.forEach((spec, index) => {
      const createdAt = new Date(
        Date.UTC(2026, 0, 5 + index, 9 + tenantIndex, 0, 0),
      ).toISOString();
      entries.push({
        id: `kn_seed_${tenant}_${String(index + 1).padStart(2, "0")}`,
        tenant,
        title: spec.title,
        body: spec.body,
        kind: spec.kind,
        tags: [...spec.tags],
        createdAt,
      });
    });
  });
  return entries;
}
