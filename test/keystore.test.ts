import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { FileKeyStore, KeyStoreUnavailableError } from "../src/gateway/keyStore.js";
import { mintKey } from "../src/gateway/mint.js";

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "custodian-keys-"));
});

describe("FileKeyStore", () => {
  it("finds a key by token hash and returns null for unknown hashes", async () => {
    const minted = mintKey({ tenants: ["acme"], label: "file-test" });
    const filePath = join(dir, "keys.json");
    await writeFile(filePath, JSON.stringify({ keys: [minted.record] }), "utf8");

    const store = new FileKeyStore(filePath);
    const found = await store.findByTokenHash(minted.record.tokenHash);
    expect(found?.keyId).toBe(minted.record.keyId);
    expect(found?.tenants).toEqual(["acme"]);

    expect(await store.findByTokenHash("0".repeat(64))).toBeNull();
  });

  it("the persisted file never contains the raw token", async () => {
    const minted = mintKey({ tenants: ["acme"] });
    const filePath = join(dir, "keys.json");
    await writeFile(filePath, JSON.stringify({ keys: [minted.record] }), "utf8");
    const raw = await readFile(filePath, "utf8");
    expect(raw).not.toContain(minted.token);
    expect(raw).toContain(minted.record.tokenHash);
  });

  it("fail-closed: missing file throws KeyStoreUnavailableError", async () => {
    const store = new FileKeyStore(join(dir, "does-not-exist.json"));
    await expect(store.findByTokenHash("0".repeat(64))).rejects.toBeInstanceOf(
      KeyStoreUnavailableError,
    );
  });

  it("fail-closed: corrupt JSON throws KeyStoreUnavailableError", async () => {
    const filePath = join(dir, "corrupt.json");
    await writeFile(filePath, "{not json", "utf8");
    const store = new FileKeyStore(filePath);
    await expect(store.findByTokenHash("0".repeat(64))).rejects.toBeInstanceOf(
      KeyStoreUnavailableError,
    );
  });

  it("fail-closed: schema-invalid file throws KeyStoreUnavailableError", async () => {
    const filePath = join(dir, "invalid.json");
    await writeFile(
      filePath,
      JSON.stringify({ keys: [{ keyId: "k", tokenHash: "nothex", tenants: [], revoked: false }] }),
      "utf8",
    );
    const store = new FileKeyStore(filePath);
    await expect(store.findByTokenHash("0".repeat(64))).rejects.toBeInstanceOf(
      KeyStoreUnavailableError,
    );
  });
});
