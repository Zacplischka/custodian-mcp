import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { JsonlAuditSink, type AuditEvent } from "../src/audit/auditSink.js";

function event(reason: string): AuditEvent {
  return { ts: "2026-06-01T00:00:00.000Z", kind: "auth", decision: "deny", reason };
}

describe("JsonlAuditSink", () => {
  it("appends one JSON line per event, in write order, creating parent dirs", async () => {
    const dir = await mkdtemp(join(tmpdir(), "custodian-audit-"));
    const filePath = join(dir, "nested", "audit.jsonl");
    const sink = new JsonlAuditSink(filePath);

    // Fire writes without awaiting in between: the sink must serialize them.
    await Promise.all([sink.write(event("first")), sink.write(event("second")), sink.write(event("third"))]);

    const lines = (await readFile(filePath, "utf8")).trim().split("\n");
    expect(lines).toHaveLength(3);
    const parsed = lines.map((line) => JSON.parse(line) as AuditEvent);
    expect(parsed.map((e) => e.reason)).toEqual(["first", "second", "third"]);
    expect(parsed[0]?.kind).toBe("auth");
    expect(parsed[0]?.decision).toBe("deny");
  });
});
