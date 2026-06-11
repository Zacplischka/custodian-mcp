import { readFile } from "node:fs/promises";
import { z } from "zod";

/**
 * A stored agent key. Note what is *not* here: the raw token. Only the
 * SHA-256 hash is persisted, so a leaked key file cannot be replayed.
 */
export interface KeyRecord {
  keyId: string;
  /** SHA-256 hex digest of the raw token. */
  tokenHash: string;
  /** Tenant allow-list for this key. */
  tenants: string[];
  revoked: boolean;
  label?: string;
  createdAt?: string;
  /** ISO timestamp after which the key stops working. */
  expiresAt?: string;
}

/**
 * Raised when the key store cannot answer at all (file missing, unreadable,
 * corrupt). The gateway translates this into a 503 — never into anonymous
 * passthrough. That is the fail-closed contract.
 */
export class KeyStoreUnavailableError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "KeyStoreUnavailableError";
  }
}

/** Port: the gateway only ever looks keys up by token hash. */
export interface KeyStore {
  /**
   * Returns the record whose `tokenHash` matches, `null` if unknown.
   * Throws {@link KeyStoreUnavailableError} when the store cannot answer.
   */
  findByTokenHash(tokenHash: string): Promise<KeyRecord | null>;
}

const keyRecordSchema = z.object({
  keyId: z.string().min(1),
  tokenHash: z.string().regex(/^[a-f0-9]{64}$/, "tokenHash must be a SHA-256 hex digest"),
  tenants: z.array(z.string().min(1)).min(1),
  revoked: z.boolean(),
  label: z.string().optional(),
  createdAt: z.string().optional(),
  expiresAt: z.string().optional(),
});

export const keyFileSchema = z.object({
  keys: z.array(keyRecordSchema),
});

export type KeyFile = z.infer<typeof keyFileSchema>;

/** In-memory key store for tests and fakes. */
export class MemoryKeyStore implements KeyStore {
  /** When true, every lookup throws — simulates a down key store. */
  unavailable = false;

  private readonly records: KeyRecord[];

  constructor(records: KeyRecord[] = []) {
    this.records = [...records];
  }

  add(record: KeyRecord): void {
    this.records.push(record);
  }

  findByTokenHash(tokenHash: string): Promise<KeyRecord | null> {
    if (this.unavailable) {
      return Promise.reject(new KeyStoreUnavailableError("key store marked unavailable"));
    }
    return Promise.resolve(this.records.find((r) => r.tokenHash === tokenHash) ?? null);
  }
}

/**
 * JSON-file-backed key store. The file is re-read on every lookup so that
 * revocations and newly minted keys take effect immediately (demo scale).
 * Any read or parse failure throws {@link KeyStoreUnavailableError}.
 */
export class FileKeyStore implements KeyStore {
  constructor(private readonly filePath: string) {}

  async findByTokenHash(tokenHash: string): Promise<KeyRecord | null> {
    let raw: string;
    try {
      raw = await readFile(this.filePath, "utf8");
    } catch (error) {
      throw new KeyStoreUnavailableError(`cannot read key file at ${this.filePath}`, { cause: error });
    }

    let parsed: KeyFile;
    try {
      parsed = keyFileSchema.parse(JSON.parse(raw));
    } catch (error) {
      throw new KeyStoreUnavailableError(`key file at ${this.filePath} is corrupt or invalid`, {
        cause: error,
      });
    }

    return parsed.keys.find((r) => r.tokenHash === tokenHash) ?? null;
  }
}
