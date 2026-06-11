import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { registerGovernedTools, type ServerContext } from "./tools.js";
import { VERSION } from "../version.js";

export type { ServerContext } from "./tools.js";

/**
 * Build an MCP server bound to one verified principal. In the HTTP path this
 * is created per request (stateless Streamable HTTP); in the stdio dev path
 * it is created once for a static dev principal.
 */
export function buildMcpServer(ctx: ServerContext): McpServer {
  const server = new McpServer({
    name: "custodian-mcp",
    version: VERSION,
  });
  registerGovernedTools(server, ctx);
  return server;
}
