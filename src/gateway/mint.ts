import { randomBytes } from "node:crypto";
import { hashToken, mintToken, type TokenEnvironment } from "./token.js";
import type { KeyRecord } from "./keyStore.js";

export interface MintKeyOptions {
  tenants: string[];
  label?: string;
  expiresAt?: string;
  env?: TokenEnvironment;
  now?: () => Date;
}

export interface MintedKey {
  /** The raw token. Shown once; never persisted. */
  token: string;
  /** The record to persist — contains only the SHA-256 hash. */
  record: KeyRecord;
}

/** Mint a new agent key. The returned record never contains the raw token. */
export function mintKey(options: MintKeyOptions): MintedKey {
  if (options.tenants.length === 0) {
    throw new Error("an agent key must be scoped to at least one tenant");
  }
  const now = options.now ?? (() => new Date());
  const token = mintToken(options.env ?? "live");
  const record: KeyRecord = {
    keyId: `key_${randomBytes(6).toString("hex")}`,
    tokenHash: hashToken(token),
    tenants: [...options.tenants],
    revoked: false,
    createdAt: now().toISOString(),
    ...(options.label !== undefined ? { label: options.label } : {}),
    ...(options.expiresAt !== undefined ? { expiresAt: options.expiresAt } : {}),
  };
  return { token, record };
}
