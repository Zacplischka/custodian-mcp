/**
 * The verified identity the gateway stamps onto a request after
 * authenticating an agent key. Everything inside the trust boundary keys off
 * this object — never off raw headers and never off the raw bearer token.
 */
export interface Principal {
  /** Stable identifier of the agent key (never the raw token). */
  keyId: string;
  /** Tenant allow-list: the only tenants this key may read from or write to. */
  tenants: readonly string[];
  /** Optional human-friendly label, e.g. "demo-acme". */
  label?: string;
}

/**
 * Header the gateway uses to stamp the verified principal inward.
 *
 * Inbound requests are never allowed to set this themselves: the gateway
 * deletes any client-supplied value (and writes a `flag` audit row) before
 * authentication runs, so a forged principal can never reach the MCP server.
 */
export const PRINCIPAL_HEADER = "x-custodian-principal";
