import { appendFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";

export type AuditKind = "auth" | "authz" | "gateway";
export type AuditDecision = "allow" | "deny" | "flag";

/**
 * One audit row. Every authentication and authorization decision — allow and
 * deny alike — produces exactly one of these, always with a reason.
 * Raw tokens never appear here; only key ids do.
 */
export interface AuditEvent {
  ts: string;
  kind: AuditKind;
  decision: AuditDecision;
  reason: string;
  keyId?: string;
  tool?: string;
  requestedTenants?: string[];
  grantedTenants?: string[];
  detail?: Record<string, unknown>;
}

/** Port: where audit rows go. Injected so tests can use an in-memory sink. */
export interface AuditSink {
  write(event: AuditEvent): void | Promise<void>;
}

/** In-memory sink for tests. */
export class MemoryAuditSink implements AuditSink {
  readonly events: AuditEvent[] = [];

  write(event: AuditEvent): void {
    this.events.push(event);
  }

  ofKind(kind: AuditKind): AuditEvent[] {
    return this.events.filter((e) => e.kind === kind);
  }
}

/**
 * Append-only JSONL file sink. Writes are serialized through an internal
 * queue so rows land in decision order.
 */
export class JsonlAuditSink implements AuditSink {
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly filePath: string) {}

  write(event: AuditEvent): Promise<void> {
    this.queue = this.queue.then(() => this.append(event));
    return this.queue;
  }

  private async append(event: AuditEvent): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true });
    await appendFile(this.filePath, `${JSON.stringify(event)}\n`, "utf8");
  }
}
