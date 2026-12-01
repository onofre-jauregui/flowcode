import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");

test("env contract file exists and holds no real values", () => {
  const path = join(root, ".env.example");
  expect(existsSync(path)).toBe(true);
  const assignments = readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => /^[A-Z0-9_]+=/.test(line));
  expect(assignments.length).toBeGreaterThan(0);
  for (const line of assignments) {
    expect(line.split("=")[1]).toBe("");
  }
});
