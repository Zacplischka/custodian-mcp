import type { IncomingMessage, ServerResponse } from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { buildMcpServer, type ServerContext } from "./mcpServer.js";

/**
 * Handle one already-authenticated HTTP request with a fresh, stateless
 * MCP server + Streamable HTTP transport bound to the verified principal.
 *
 * Stateless on purpose: no session ids means no session state to confuse
 * across tenants, and every single request re-derives its authority from the
 * principal the gateway stamped.
 */
export async function handleMcpRequest(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: ServerContext,
): Promise<void> {
  const server = buildMcpServer(ctx);
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });

  res.on("close", () => {
    void transport.close();
    void server.close();
  });

  await server.connect(transport);
  await transport.handleRequest(req, res);
}
