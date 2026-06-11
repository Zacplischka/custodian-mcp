import { describe, expect, it } from "vitest";
import { authenticate } from "../src/gateway/authenticate.js";
import { KeyStoreUnavailableError, MemoryKeyStore } from "../src/gateway/keyStore.js";
import { mintKey } from "../src/gateway/mint.js";
import { hashToken, mintToken, TOKEN_PATTERN } from "../src/gateway/token.js";

const NOW = new Date("2026-06-01T00:00:00Z");

function storeWith(...records: ReturnType<typeof mintKey>[]): MemoryKeyStore {
  return new MemoryKeyStore(records.map((m) => m.record));
}

describe("token minting and hashing", () => {
  it("mints tokens matching the documented pattern", () => {
    expect(mintToken()).toMatch(TOKEN_PATTERN);
    expect(mintToken("test")).toMatch(/^ak_test_/);
  });

  it("hashes are stable 64-char hex digests", () => {
    const token = mintToken();
    expect(hashToken(token)).toBe(hashToken(token));
    expect(hashToken(token)).toMatch(/^[a-f0-9]{64}$/);
  });

  it("minted records contain the hash but never the raw token", () => {
    const minted = mintKey({ tenants: ["acme"], label: "t" });
    expect(minted.record.tokenHash).toBe(hashToken(minted.token));
    expect(JSON.stringify(minted.record)).not.toContain(minted.token);
  });

  it("refuses to mint a key with no tenants", () => {
    expect(() => mintKey({ tenants: [] })).toThrow(/at least one tenant/);
  });
});

describe("authenticate: 401 reason matrix", () => {
  it("missing token", async () => {
    const result = await authenticate(undefined, storeWith(), NOW);
    expect(result).toEqual({ ok: false, reason: "missing_token" });
    expect(await authenticate("   ", storeWith(), NOW)).toEqual({
      ok: false,
      reason: "missing_token",
    });
  });

  it("malformed: wrong scheme", async () => {
    expect(await authenticate("Basic abc123", storeWith(), NOW)).toEqual({
      ok: false,
      reason: "malformed_token",
    });
  });

  it("malformed: bearer token that is not an agent key", async () => {
    expect(await authenticate("Bearer not-a-key", storeWith(), NOW)).toEqual({
      ok: false,
      reason: "malformed_token",
    });
    expect(await authenticate("Bearer ak_live_TOOSHORT", storeWith(), NOW)).toEqual({
      ok: false,
      reason: "malformed_token",
    });
  });

  it("unknown key: well-formed but not in the store", async () => {
    const result = await authenticate(`Bearer ${mintToken()}`, storeWith(), NOW);
    expect(result).toEqual({ ok: false, reason: "unknown_key" });
  });

  it("revoked key", async () => {
    const minted = mintKey({ tenants: ["acme"] });
    minted.record.revoked = true;
    const result = await authenticate(`Bearer ${minted.token}`, storeWith(minted), NOW);
    expect(result).toEqual({ ok: false, reason: "revoked_key" });
  });

  it("expired key", async () => {
    const minted = mintKey({ tenants: ["acme"], expiresAt: "2026-01-01T00:00:00Z" });
    const result = await authenticate(`Bearer ${minted.token}`, storeWith(minted), NOW);
    expect(result).toEqual({ ok: false, reason: "expired_key" });
  });

  it("a future expiry still authenticates", async () => {
    const minted = mintKey({ tenants: ["acme"], expiresAt: "2030-01-01T00:00:00Z" });
    const result = await authenticate(`Bearer ${minted.token}`, storeWith(minted), NOW);
    expect(result.ok).toBe(true);
  });

  it("valid key yields a principal with the key's tenant allow-list", async () => {
    const minted = mintKey({ tenants: ["acme", "globex"], label: "multi" });
    const result = await authenticate(`Bearer ${minted.token}`, storeWith(minted), NOW);
    expect(result).toEqual({
      ok: true,
      principal: {
        keyId: minted.record.keyId,
        tenants: ["acme", "globex"],
        label: "multi",
      },
    });
  });

  it("bearer scheme is case-insensitive", async () => {
    const minted = mintKey({ tenants: ["acme"] });
    const result = await authenticate(`bearer ${minted.token}`, storeWith(minted), NOW);
    expect(result.ok).toBe(true);
  });
});

describe("authenticate: fail-closed", () => {
  it("propagates KeyStoreUnavailableError instead of denying anonymously", async () => {
    const store = storeWith();
    store.unavailable = true;
    await expect(authenticate(`Bearer ${mintToken()}`, store, NOW)).rejects.toBeInstanceOf(
      KeyStoreUnavailableError,
    );
  });
});
