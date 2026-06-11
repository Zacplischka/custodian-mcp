import { z } from "zod";
import type { McpServer, ToolCallback } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { AuditSink } from "../audit/auditSink.js";
import type { Principal } from "../gateway/principal.js";

/**
 * The Tool Envelope: the single adapter every governed tool registers
 * through. It enforces parse-then-authorize STRUCTURALLY — the order lives in
 * one function, so no individual tool can forget an authorization check or
 * run its handler before the tenant scope is resolved.
 *
 * Flow, in fixed order:
 *   1. zod-parse the arguments (strict). Failure → structured error; the
 *      authorizer and handler are never reached.
 *   2. resolve the tenant scope against the principal's allow-list. Denial →
 *      structured deny result + audit row; the handler is never reached.
 *   3. write the allow audit row, then run the handler with the granted scope.
 */

export type TenantAccess<A> =
  | {
      mode: "read";
      /** Tenants the caller asked for; undefined/empty means "everything I'm allowed". */
      requestedTenants: (args: A) => readonly string[] | undefined;
    }
  | {
      mode: "write";
      /** The single tenant this write targets. */
      targetTenant: (args: A) => string;
    };

export type ScopeResolution =
  | { ok: true; scope: string[]; requestedTenants: string[] }
  | {
      ok: false;
      reason: "tenant_out_of_scope";
      requestedTenants: string[];
      allowedTenants: string[];
    };

/**
 * Pure authorization: intersect the request with the principal's allow-list.
 * Reads: explicitly requested tenants must all be allowed (otherwise deny);
 * no request means the full allow-list. Writes: the target tenant must be on
 * the allow-list.
 */
export function resolveTenantScope<A>(
  access: TenantAccess<A>,
  args: A,
  principal: Principal,
): ScopeResolution {
  const allowed = [...principal.tenants];

  if (access.mode === "write") {
    const target = access.targetTenant(args);
    if (!allowed.includes(target)) {
      return {
        ok: false,
        reason: "tenant_out_of_scope",
        requestedTenants: [target],
        allowedTenants: allowed,
      };
    }
    return { ok: true, scope: [target], requestedTenants: [target] };
  }

  const requestedRaw = access.requestedTenants(args);
  const requested = requestedRaw === undefined ? [] : [...new Set(requestedRaw)];
  if (requested.length === 0) {
    return { ok: true, scope: allowed, requestedTenants: [] };
  }
  const outOfScope = requested.filter((tenant) => !allowed.includes(tenant));
  if (outOfScope.length > 0) {
    return {
      ok: false,
      reason: "tenant_out_of_scope",
      requestedTenants: requested,
      allowedTenants: allowed,
    };
  }
  return { ok: true, scope: requested, requestedTenants: requested };
}

export interface ToolAnnotations {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

export interface GovernedToolSpec<Shape extends z.ZodRawShape> {
  name: string;
  title: string;
  description: string;
  shape: Shape;
  annotations?: ToolAnnotations;
  access: TenantAccess<z.output<z.ZodObject<Shape>>>;
  /**
   * The business logic. Receives parsed args and the GRANTED tenant scope —
   * handlers must use the scope, never raw tenant arguments, when touching
   * the store. Returns a JSON-serializable payload.
   */
  handler: (args: z.output<z.ZodObject<Shape>>, scope: readonly string[]) => Promise<unknown>;
}

export interface EnvelopeContext {
  principal: Principal;
  audit: AuditSink;
  now?: () => Date;
}

export interface EnvelopeResult {
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
}

function jsonResult(payload: unknown, isError = false): EnvelopeResult {
  return {
    content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
    ...(isError ? { isError: true } : {}),
  };
}

export function createEnvelope<Shape extends z.ZodRawShape>(
  spec: GovernedToolSpec<Shape>,
  ctx: EnvelopeContext,
): (rawArgs: unknown) => Promise<EnvelopeResult> {
  const schema = z.object(spec.shape).strict();
  const now = ctx.now ?? (() => new Date());

  return async (rawArgs: unknown): Promise<EnvelopeResult> => {
    // 1. Parse. Nothing else runs on failure — not even the authorizer.
    const parsed = schema.safeParse(rawArgs ?? {});
    if (!parsed.success) {
      return jsonResult(
        {
          error: "invalid_arguments",
          tool: spec.name,
          issues: parsed.error.issues.map((issue) => ({
            path: issue.path.join("."),
            message: issue.message,
          })),
        },
        true,
      );
    }

    // 2. Authorize against the principal's tenant allow-list.
    const resolution = resolveTenantScope(spec.access, parsed.data, ctx.principal);
    if (!resolution.ok) {
      await ctx.audit.write({
        ts: now().toISOString(),
        kind: "authz",
        decision: "deny",
        reason: resolution.reason,
        keyId: ctx.principal.keyId,
        tool: spec.name,
        requestedTenants: resolution.requestedTenants,
        grantedTenants: [],
      });
      return jsonResult(
        {
          error: "tenant_out_of_scope",
          tool: spec.name,
          message: `This agent key is not authorized for tenant(s): ${resolution.requestedTenants
            .filter((t) => !resolution.allowedTenants.includes(t))
            .join(", ")}.`,
          requestedTenants: resolution.requestedTenants,
          allowedTenants: resolution.allowedTenants,
        },
        true,
      );
    }

    await ctx.audit.write({
      ts: now().toISOString(),
      kind: "authz",
      decision: "allow",
      reason: "tenant_scope_granted",
      keyId: ctx.principal.keyId,
      tool: spec.name,
      requestedTenants: resolution.requestedTenants,
      grantedTenants: resolution.scope,
    });

    // 3. Only now does the handler run, with the granted scope.
    try {
      const payload = await spec.handler(parsed.data, resolution.scope);
      return jsonResult(payload);
    } catch (error) {
      return jsonResult(
        {
          error: "tool_failed",
          tool: spec.name,
          message: error instanceof Error ? error.message : String(error),
        },
        true,
      );
    }
  };
}

/** Register a governed tool on an McpServer via the envelope. */
export function registerGovernedTool<Shape extends z.ZodRawShape>(
  server: McpServer,
  ctx: EnvelopeContext,
  spec: GovernedToolSpec<Shape>,
): void {
  const run = createEnvelope(spec, ctx);
  // The SDK's ToolCallback<Shape> is a conditional type over the generic
  // shape, which TypeScript cannot resolve inside this generic function —
  // hence the explicit cast. The callback itself accepts unknown and lets
  // the envelope do the (strict) parsing.
  const callback = (async (args: unknown): Promise<CallToolResult> =>
    (await run(args)) as CallToolResult) as unknown as ToolCallback<Shape>;
  server.registerTool(
    spec.name,
    {
      title: spec.title,
      description: spec.description,
      inputSchema: spec.shape,
      ...(spec.annotations !== undefined ? { annotations: spec.annotations } : {}),
    },
    callback,
  );
}
