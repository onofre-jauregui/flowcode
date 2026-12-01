import { sha256 } from "../research/public-page";

const retrievedAt = "2026-11-23T03:57:00Z";

export const capabilities = [{
  id: "dynamic-external-destination",
  evidenceId: "flow-dynamic",
  passage: "Tracking multiple codes within a single, consolidated effort allows for seamless performance comparison and optimization of underperforming codes.",
  publisher: "Flowcode Enterprise",
  url: "https://help.flowcode.com/enterprise/en/articles/10629168-how-to-set-up-dynamic-codes-to-external-destinations",
  statement: "Send scans to the existing URL and compare scans by placement.",
  metric: "Scans per placement. Report completed actions only when a verified completion event can be attributed.",
}];

export const catalog = { version: "2026-11-22", entries: capabilities };

export function capabilityEvidence(capability: typeof capabilities[number]) {
  return {
    id: capability.evidenceId, url: capability.url, publisher: capability.publisher,
    passage: capability.passage, retrievedAt, sha256: sha256(capability.passage),
  };
}
