#!/usr/bin/env node
/**
 * Mint demo agent keys.
 *
 * The raw token is printed exactly once; only its SHA-256 hash is stored in
 * the key file. Lose the token and you mint a new key — there is no recovery
 * by design.
 *
 * Usage:
 *   npm run keys                                  # default demo set
 *   npm run keys -- --tenants acme,globex         # one key for these tenants
 *   npm run keys -- --tenants acme --label ci --expires 2027-01-01T00:00:00Z
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { mintKey } from "../gateway/mint.js";
import { keyFileSchema, type KeyFile } from "../gateway/keyStore.js";

interface KeysCliArgs {
  tenants?: string[];
  label?: string;
  expires?: string;
  file?: string;
}

function parseArgs(argv: string[]): KeysCliArgs {
  const args: KeysCliArgs = {};
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const value = argv[i + 1];
    switch (flag) {
      case "--tenants":
        if (value === undefined) throw new Error("--tenants requires a comma-separated value");
        args.tenants = value
          .split(",")
          .map((t) => t.trim())
          .filter((t) => t.length > 0);
        i += 1;
        break;
      case "--label":
        if (value === undefined) throw new Error("--label requires a value");
        args.label = value;
        i += 1;
        break;
      case "--expires":
        if (value === undefined) throw new Error("--expires requires an ISO timestamp");
        args.expires = value;
        i += 1;
        break;
      case "--file":
        if (value === undefined) throw new Error("--file requires a path");
        args.file = value;
        i += 1;
        break;
      default:
        throw new Error(`unknown flag: ${flag ?? ""}`);
    }
  }
  return args;
}

async function loadKeyFile(filePath: string): Promise<KeyFile> {
  try {
    const raw = await readFile(filePath, "utf8");
    return keyFileSchema.parse(JSON.parse(raw));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { keys: [] };
    }
    throw new Error(`existing key file at ${filePath} is unreadable or invalid — refusing to overwrite`, {
      cause: error,
    });
  }
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const filePath = args.file ?? process.env.CUSTODIAN_KEYS_FILE ?? "data/keys.json";

  const specs =
    args.tenants !== undefined
      ? [
          {
            tenants: args.tenants,
            ...(args.label !== undefined ? { label: args.label } : {}),
            ...(args.expires !== undefined ? { expiresAt: args.expires } : {}),
          },
        ]
      : [
          { tenants: ["acme"], label: "demo-acme" },
          { tenants: ["globex"], label: "demo-globex" },
          { tenants: ["initech"], label: "demo-initech" },
          { tenants: ["acme", "globex"], label: "demo-multi" },
        ];

  const keyFile = await loadKeyFile(filePath);
  const minted = specs.map((spec) => mintKey(spec));
  keyFile.keys.push(...minted.map((m) => m.record));

  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, `${JSON.stringify(keyFile, null, 2)}\n`, "utf8");

  console.log(`Minted ${minted.length} agent key(s) into ${filePath} (SHA-256 hashes only).`);
  console.log("RAW TOKENS — shown once, never stored. Copy them now:\n");
  for (const { token, record } of minted) {
    const label = record.label !== undefined ? ` (${record.label})` : "";
    console.log(`  ${record.keyId}${label}  tenants=[${record.tenants.join(", ")}]`);
    console.log(`    ${token}\n`);
  }
}

main().catch((error: unknown) => {
  console.error("key minting failed:", error instanceof Error ? error.message : error);
  process.exit(1);
});
