import { createHash, randomBytes } from "node:crypto";

/**
 * Agent tokens look like `ak_live_<40 hex chars>` (or `ak_test_…`).
 * The raw token is shown exactly once at mint time; the key store keeps only
 * its SHA-256 hash.
 */
export const TOKEN_PATTERN = /^ak_(live|test)_[a-f0-9]{40}$/;

export type TokenEnvironment = "live" | "test";

/** SHA-256 hex digest of a raw token — the only form ever persisted. */
export function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** Mint a new raw token. Callers must treat the return value as show-once. */
export function mintToken(env: TokenEnvironment = "live"): string {
  return `ak_${env}_${randomBytes(20).toString("hex")}`;
}
