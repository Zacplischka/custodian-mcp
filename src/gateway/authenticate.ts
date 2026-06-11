import { hashToken, TOKEN_PATTERN } from "./token.js";
import type { KeyStore } from "./keyStore.js";
import type { Principal } from "./principal.js";

/**
 * The structured 401 reason matrix. Every authentication failure maps to
 * exactly one of these, both in the HTTP response and in the audit log.
 */
export const AUTH_FAILURE_REASONS = [
  "missing_token",
  "malformed_token",
  "unknown_key",
  "revoked_key",
  "expired_key",
] as const;

export type AuthFailureReason = (typeof AUTH_FAILURE_REASONS)[number];

export type AuthResult =
  | { ok: true; principal: Principal }
  | { ok: false; reason: AuthFailureReason };

/**
 * Authenticate a raw `Authorization` header value against the key store.
 *
 * Propagates {@link KeyStoreUnavailableError} from the store untouched — the
 * gateway turns that into a 503 (fail closed), never into a pass.
 */
export async function authenticate(
  authorizationHeader: string | undefined,
  keyStore: KeyStore,
  now: Date,
): Promise<AuthResult> {
  if (authorizationHeader === undefined || authorizationHeader.trim() === "") {
    return { ok: false, reason: "missing_token" };
  }

  const match = /^Bearer\s+(\S+)$/i.exec(authorizationHeader.trim());
  const token = match?.[1];
  if (token === undefined || !TOKEN_PATTERN.test(token)) {
    return { ok: false, reason: "malformed_token" };
  }

  const record = await keyStore.findByTokenHash(hashToken(token));
  if (record === null) {
    return { ok: false, reason: "unknown_key" };
  }
  if (record.revoked) {
    return { ok: false, reason: "revoked_key" };
  }
  if (record.expiresAt !== undefined && new Date(record.expiresAt).getTime() <= now.getTime()) {
    return { ok: false, reason: "expired_key" };
  }

  return {
    ok: true,
    principal: {
      keyId: record.keyId,
      tenants: [...record.tenants],
      ...(record.label !== undefined ? { label: record.label } : {}),
    },
  };
}
