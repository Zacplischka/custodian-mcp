import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { authenticate } from "./authenticate.js";
import { KeyStoreUnavailableError, type KeyStore } from "./keyStore.js";
import { PRINCIPAL_HEADER } from "./principal.js";
import { handleMcpRequest } from "../server/http.js";
import type { AuditSink } from "../audit/auditSink.js";
import type { KnowledgeStore } from "../store/knowledgeStore.js";

export interface GatewayDeps {
  keyStore: KeyStore;
  auditSink: AuditSink;
  knowledgeStore: KnowledgeStore;
  now?: () => Date;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

/**
 * The fail-closed agent-key gateway. Plain node:http — no framework.
 *
 * Per request, in order:
 *   1. Strip (and flag-audit) any inbound principal header — clients can
 *      never assert their own identity.
 *   2. Authenticate the bearer token against the key store (hash lookup).
 *      Key store unreadable → 503; never anonymous passthrough.
 *      Bad token → 401 with a structured reason from the reason matrix.
 *   3. Drop the raw Authorization header so it never travels further inward.
 *   4. Stamp the verified principal and hand off to the MCP server.
 *
 * Every decision — allow and deny — is written to the audit sink.
 */
export function createGateway(deps: GatewayDeps): Server {
  const now = deps.now ?? (() => new Date());

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://gateway.internal");

    if (url.pathname === "/healthz") {
      sendJson(res, 200, { status: "ok", service: "custodian-mcp" });
      return;
    }

    if (url.pathname !== "/mcp") {
      sendJson(res, 404, { error: "not_found" });
      return;
    }

    // 1. Forged-principal defence: the inbound header is deleted before
    // anything else looks at the request, and the attempt is flagged.
    if (req.headers[PRINCIPAL_HEADER] !== undefined) {
      delete req.headers[PRINCIPAL_HEADER];
      await deps.auditSink.write({
        ts: now().toISOString(),
        kind: "gateway",
        decision: "flag",
        reason: "forged_principal_header_stripped",
        detail: { method: req.method ?? "UNKNOWN", path: url.pathname },
      });
    }

    // 2. Authenticate. The key store being down is a 503, not a pass.
    let auth;
    try {
      auth = await authenticate(req.headers.authorization, deps.keyStore, now());
    } catch (error) {
      if (error instanceof KeyStoreUnavailableError) {
        await deps.auditSink.write({
          ts: now().toISOString(),
          kind: "auth",
          decision: "deny",
          reason: "key_store_unavailable",
        });
        sendJson(res, 503, {
          error: "key_store_unavailable",
          message:
            "Fail-closed: the agent-key store could not be read, so no request is allowed through.",
        });
        return;
      }
      throw error;
    }

    // 3. The raw token stops here, success or failure.
    delete req.headers.authorization;

    if (!auth.ok) {
      await deps.auditSink.write({
        ts: now().toISOString(),
        kind: "auth",
        decision: "deny",
        reason: auth.reason,
      });
      sendJson(res, 401, { error: "unauthorized", reason: auth.reason });
      return;
    }

    await deps.auditSink.write({
      ts: now().toISOString(),
      kind: "auth",
      decision: "allow",
      reason: "key_verified",
      keyId: auth.principal.keyId,
      grantedTenants: [...auth.principal.tenants],
    });

    // 4. Stamp the verified principal inward and hand off.
    req.headers[PRINCIPAL_HEADER] = JSON.stringify(auth.principal);
    await handleMcpRequest(req, res, {
      principal: auth.principal,
      store: deps.knowledgeStore,
      audit: deps.auditSink,
      ...(deps.now !== undefined ? { now: deps.now } : {}),
    });
  }

  return createServer((req, res) => {
    void handle(req, res).catch((error: unknown) => {
      // Unexpected failure: still fail closed with a generic error.
      // eslint-disable-next-line no-console
      console.error("gateway error:", error);
      if (!res.headersSent) {
        sendJson(res, 500, { error: "internal_error" });
      } else {
        res.end();
      }
    });
  });
}
