import { expect, test } from "bun:test";
import { createAuditWriter, type AuditRecord } from "../lib/runs/audit";

test("an audit retry preserves the original sequence, event content and reconstructed report", async () => {
  const saved = new Map<number, AuditRecord>();
  let failOnce = true;
  const writer = createAuditWriter(async rows => {
    for (const row of rows) saved.set(row.seq, row);
    if (failOnce) { failOnce = false; throw new Error("Lost acknowledgement"); }
  });
  const candidate = { ideas: ["first"], parse: () => undefined };
  writer.record("application.draft", candidate);
  candidate.ideas.length = 0;
  const report = { findings: ["observed"], possibleUses: [] };
  writer.record("report.snapshot", report);
  await writer.flush();
  expect([...saved.keys()]).toEqual([1, 2]);
  expect(saved.get(1)?.detail).toEqual({ ideas: ["first"] });
  expect(saved.get(2)?.detail).toEqual(report);
});
