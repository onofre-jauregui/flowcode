export const QUALIFICATION_POLICY_VERSION = "v1";

type Check = "activity" | "fit" | "timing";
type EvidenceIds = readonly string[];

type Unknown = { state: "unknown" };
type RuledOut = { state: "ruled_out"; evidenceIds: EvidenceIds };
type Documented = { state: "confirmed"; evidenceIds: EvidenceIds };

type Activity = Unknown | RuledOut | (Documented & {
  audienceAction: string;
  window: { kind: "ongoing" } | { kind: "dated"; endsAt: number };
});

type Fit = Unknown | RuledOut | { state: "confirmed"; capabilityId: string };

type Timing = Unknown | RuledOut | (Documented & { deadline?: number });

export type CandidatePlacement = {
  id: string;
  activity: Activity;
  fit: Fit;
  timing: Timing;
};

export type ResearchSnapshot = {
  id: string;
  coverage: "complete" | "incomplete";
  sources: readonly { id: string; passage: string }[];
  placements: readonly CandidatePlacement[];
};

export type CapabilityCatalog = {
  version: string;
  entries: readonly { id: string; evidenceId: string; passage: string }[];
};

type Reason =
  | "activity_confirmed" | "activity_unknown" | "activity_ruled_out"
  | "activity_expired" | "audience_action_missing"
  | "fit_confirmed" | "fit_unknown" | "fit_ruled_out" | "capability_unverified"
  | "timing_confirmed" | "timing_unknown" | "timing_ruled_out"
  | "deadline_passed" | "evidence_unverified" | "invalid_date";

type Finding = {
  state: "confirmed" | "unknown" | "ruled_out";
  reason: Reason;
  evidenceIds: EvidenceIds;
};

type PlacementDecision = {
  placementId: string;
  checks: Record<Check, Finding>;
  disposition: "eligible" | "ask_first" | "ruled_out" | "unresolved";
  question?: string;
  capabilityId?: string;
};

export type QualificationDecision = {
  snapshotId: string;
  catalogVersion: string;
  policyVersion: typeof QUALIFICATION_POLICY_VERSION;
  asOf: number;
  coverage: ResearchSnapshot["coverage"];
  disposition: "reach_out" | "ask_first" | "hold" | "research_incomplete";
  placements: readonly PlacementDecision[];
  eligiblePlacementIds: readonly string[];
};

const questions: Record<Exclude<Check, "activity">, string> = {
  fit: "What does the audience need to do, or what outcome needs to be measured, to confirm whether a Flow capability fits?",
  timing: "Can this placement still be introduced or changed in time?",
};

function unknown(reason: Reason): Finding {
  return { state: "unknown", reason, evidenceIds: [] };
}

function documentedFinding(
  fact: RuledOut | Documented,
  sourceIds: ReadonlySet<string>,
  reason: Reason,
): Finding {
  if (!fact.evidenceIds.length || fact.evidenceIds.some(id => !sourceIds.has(id))) {
    return unknown("evidence_unverified");
  }
  return { state: fact.state, reason, evidenceIds: [...new Set(fact.evidenceIds)] };
}

function assessActivity(
  activity: Activity,
  sourceIds: ReadonlySet<string>,
  asOf: number,
): Finding {
  if (activity.state === "unknown") return unknown("activity_unknown");
  if (activity.state === "ruled_out") {
    return documentedFinding(activity, sourceIds, "activity_ruled_out");
  }
  const finding = documentedFinding(activity, sourceIds, "activity_confirmed");
  if (finding.state === "unknown") return finding;
  if (activity.window.kind === "dated") {
    if (!Number.isFinite(activity.window.endsAt)) return unknown("invalid_date");
    if (activity.window.endsAt <= asOf) {
      return { ...finding, state: "ruled_out", reason: "activity_expired" };
    }
  }
  if (!activity.audienceAction.trim()) {
    return { ...finding, state: "unknown", reason: "audience_action_missing" };
  }
  return finding;
}

function assessFit(
  fit: Fit,
  sourceIds: ReadonlySet<string>,
  capabilities: ReadonlyMap<string, CapabilityCatalog["entries"][number]>,
): Finding {
  if (fit.state === "unknown") return unknown("fit_unknown");
  if (fit.state === "ruled_out") return documentedFinding(fit, sourceIds, "fit_ruled_out");
  const capability = capabilities.get(fit.capabilityId);
  if (!capability?.evidenceId.trim() || !capability.passage.trim()) {
    return unknown("capability_unverified");
  }
  return { state: "confirmed", reason: "fit_confirmed", evidenceIds: [capability.evidenceId] };
}

function assessTiming(timing: Timing, sourceIds: ReadonlySet<string>, asOf: number): Finding {
  if (timing.state === "unknown") return unknown("timing_unknown");
  if (timing.state === "ruled_out") return documentedFinding(timing, sourceIds, "timing_ruled_out");
  const finding = documentedFinding(timing, sourceIds, "timing_confirmed");
  if (finding.state === "unknown" || timing.deadline === undefined) return finding;
  if (!Number.isFinite(timing.deadline)) return unknown("invalid_date");
  if (timing.deadline <= asOf) {
    return { ...finding, state: "ruled_out", reason: "deadline_passed" };
  }
  return finding;
}

function assessPlacement(
  placement: CandidatePlacement,
  sourceIds: ReadonlySet<string>,
  capabilities: ReadonlyMap<string, CapabilityCatalog["entries"][number]>,
  asOf: number,
): PlacementDecision {
  const checks = {
    activity: assessActivity(placement.activity, sourceIds, asOf),
    fit: assessFit(placement.fit, sourceIds, capabilities),
    timing: assessTiming(placement.timing, sourceIds, asOf),
  };
  const decision = { placementId: placement.id, checks };
  const keys: Check[] = ["activity", "fit", "timing"];

  if (keys.some(key => checks[key].state === "ruled_out")) {
    return { ...decision, disposition: "ruled_out" };
  }

  const missing = keys.filter(key => checks[key].state === "unknown");
  if (missing.length === 0 && placement.fit.state === "confirmed") {
    return { ...decision, disposition: "eligible", capabilityId: placement.fit.capabilityId };
  }
  const [missingCheck] = missing;
  if (missing.length === 1 && missingCheck && missingCheck !== "activity") {
    return { ...decision, disposition: "ask_first", question: questions[missingCheck] };
  }
  return { ...decision, disposition: "unresolved" };
}

/** Check normalized placement facts against captured evidence at the supplied Unix millisecond time. */
export function assessEligibility(
  snapshot: ResearchSnapshot,
  catalog: CapabilityCatalog,
  asOf: number,
  policyVersion: typeof QUALIFICATION_POLICY_VERSION,
): QualificationDecision {
  if (!Number.isFinite(asOf)) throw new RangeError("asOf must be a finite Unix millisecond time");
  if (policyVersion !== QUALIFICATION_POLICY_VERSION) {
    throw new RangeError("Unsupported qualification policy version");
  }

  const sourceIds = new Set(snapshot.sources.filter(source => source.passage.trim()).map(source => source.id));
  const capabilities = new Map(catalog.entries.map(entry => [entry.id, entry]));
  const placements = snapshot.placements.map(placement =>
    assessPlacement(placement, sourceIds, capabilities, asOf),
  );
  const eligiblePlacementIds = placements
    .filter(placement => placement.disposition === "eligible")
    .map(placement => placement.placementId);
  let disposition: QualificationDecision["disposition"] = "hold";
  if (eligiblePlacementIds.length) {
    disposition = "reach_out";
  } else if (snapshot.coverage === "incomplete") {
    disposition = "research_incomplete";
  } else if (placements.some(placement => placement.disposition === "ask_first")) {
    disposition = "ask_first";
  } else if (placements.some(placement => placement.disposition === "unresolved")) {
    disposition = "research_incomplete";
  }

  return {
    snapshotId: snapshot.id,
    catalogVersion: catalog.version,
    policyVersion,
    asOf,
    coverage: snapshot.coverage,
    disposition,
    placements,
    eligiblePlacementIds,
  };
}
