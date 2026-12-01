import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { assessEligibility } from "../lib/qualification/policy.ts";

const fixture = JSON.parse(readFileSync(new URL("./fixtures/qualification.json", import.meta.url), "utf8"));
const { asOf, catalog, policyVersion, snapshot } = fixture;
const [screen, printed] = snapshot.placements;

function assess(placements, overrides = {}) {
  return assessEligibility({ ...snapshot, placements, ...overrides }, catalog, asOf, policyVersion);
}

const generationCases = [
  { missing: [], expected: "reach_out" },
  { missing: ["activity"], expected: "research_incomplete" },
  { missing: ["fit"], expected: "ask_first" },
  { missing: ["timing"], expected: "ask_first" },
  { missing: ["activity", "fit"], expected: "research_incomplete" },
  { missing: ["activity", "timing"], expected: "research_incomplete" },
  { missing: ["fit", "timing"], expected: "research_incomplete" },
  { missing: ["activity", "fit", "timing"], expected: "research_incomplete" },
];

for (const { missing, expected } of generationCases) {
  test(`generation gate with ${missing.length ? missing.join(" and ") + " missing" : "all checks confirmed"}`, () => {
    const placement = { ...screen, id: "candidate" };
    for (const check of missing) placement[check] = { state: "unknown" };

    const result = assess([placement]);
    assert.equal(result.disposition, expected);
    assert.deepEqual(result.eligiblePlacementIds, missing.length ? [] : [placement.id]);
    for (const check of ["activity", "fit", "timing"]) {
      assert.equal(result.placements[0].checks[check].state, missing.includes(check) ? "unknown" : "confirmed");
    }
  });
}

test("a closed print placement does not disqualify an eligible screen at the same company", () => {
  const result = assess([printed, screen]);
  assert.equal(result.disposition, "reach_out");
  assert.deepEqual(result.eligiblePlacementIds, ["venue-screen"]);
  assert.equal(result.placements[0].checks.timing.reason, "timing_ruled_out");
  assert.deepEqual(result.placements[0].checks.timing.evidenceIds, ["print"]);
  assert.equal(result.placements[1].capabilityId, "qr-registration");
  assert.deepEqual(result.placements[1].checks.activity.evidenceIds, ["show"]);
  assert.deepEqual(result.placements[1].checks.fit.evidenceIds, ["flow-qr-1"]);
  assert.deepEqual(result.placements[1].checks.timing.evidenceIds, ["screen"]);
});

test("unknown timing yields a targeted question and no eligible placement", () => {
  const result = assess([{ ...screen, timing: { state: "unknown" } }]);
  assert.equal(result.disposition, "ask_first");
  assert.deepEqual(result.eligiblePlacementIds, []);
  assert.equal(result.placements[0].checks.timing.reason, "timing_unknown");
  assert.match(result.placements[0].question, /in time/);
});

test("an exhausted window closes the placement at the deadline", () => {
  const result = assessEligibility(snapshot, catalog, screen.timing.deadline, policyVersion);
  assert.equal(result.disposition, "hold");
  assert.equal(result.placements[0].checks.timing.reason, "deadline_passed");
});

test("a closed print run yields Hold when there is no other viable placement", () => {
  assert.equal(assess([printed]).disposition, "hold");
});

test("an expired activity is ruled out even when timing has no fixed deadline", () => {
  const expired = {
    ...screen,
    activity: { ...screen.activity, window: { kind: "dated", endsAt: asOf - 1 } },
    timing: { state: "confirmed", evidenceIds: ["screen"] },
  };
  const result = assess([expired]);
  assert.equal(result.disposition, "hold");
  assert.equal(result.placements[0].checks.activity.reason, "activity_expired");
});

test("complete research with no candidates yields Hold", () => {
  assert.equal(assess([]).disposition, "hold");
});

test("failed coverage never looks like a factual Hold", () => {
  const result = assess([printed], { coverage: "incomplete" });
  assert.equal(result.disposition, "research_incomplete");
  assert.equal(result.coverage, "incomplete");
});

test("incomplete coverage remains visible alongside an independently verified placement", () => {
  const result = assess([screen], { coverage: "incomplete" });
  assert.equal(result.disposition, "reach_out");
  assert.equal(result.coverage, "incomplete");
});

test("removing a required source passage prevents the placement from qualifying", () => {
  const result = assess([screen], { sources: snapshot.sources.filter(source => source.id !== "screen") });
  assert.equal(result.disposition, "ask_first");
  assert.equal(result.placements[0].checks.timing.reason, "evidence_unverified");
  assert.deepEqual(result.eligiblePlacementIds, []);
});

test("unknown catalog ID cannot satisfy the Flow fit check", () => {
  const result = assess([{ ...screen, fit: { state: "confirmed", capabilityId: "absent" } }]);
  assert.equal(result.disposition, "ask_first");
  assert.equal(result.placements[0].checks.fit.reason, "capability_unverified");
  assert.deepEqual(result.eligiblePlacementIds, []);
});

test("no established activity and multiple unknowns yield incomplete research", () => {
  const result = assess([{ ...screen, activity: { state: "unknown" }, timing: { state: "unknown" } }]);
  assert.equal(result.disposition, "research_incomplete");
  assert.equal(result.placements[0].checks.activity.reason, "activity_unknown");
  assert.equal(result.placements[0].question, undefined);
});

test("frozen inputs and as-of time reproduce the same decision and version provenance", () => {
  const before = JSON.stringify(fixture);
  const result = assess(snapshot.placements);
  assert.deepEqual(result, assess(snapshot.placements));
  assert.equal(JSON.stringify(fixture), before);
  assert.equal(result.snapshotId, snapshot.id);
  assert.equal(result.policyVersion, policyVersion);
  assert.equal(result.catalogVersion, catalog.version);
  assert.equal(result.asOf, asOf);
});
