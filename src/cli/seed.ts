#!/usr/bin/env node
/**
 * Generate the synthetic seed corpus: obviously-fictional knowledge entries
 * for the three demo tenants (acme, globex, initech). Deterministic — no
 * randomness, fixed ids and timestamps.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { SYNTHETIC_TENANTS, syntheticSeedEntries } from "../seed/syntheticData.js";

async function main(): Promise<void> {
  const filePath = process.env.CUSTODIAN_DATA_FILE ?? "data/seed/knowledge.json";
  const entries = syntheticSeedEntries();

  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, `${JSON.stringify({ entries }, null, 2)}\n`, "utf8");

  console.log(
    `Wrote ${entries.length} synthetic knowledge entries for fictional tenants ` +
      `${SYNTHETIC_TENANTS.join(", ")} to ${filePath}`,
  );
  console.log("All seed data is invented for this demo; none of it describes a real client.");
}

main().catch((error: unknown) => {
  console.error("seed failed:", error);
  process.exit(1);
});
