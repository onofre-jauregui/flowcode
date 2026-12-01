import type { QualificationDecision } from "../qualification/policy";

export type Effort = "quick" | "deep";
export type ActivityCategory = "campaign" | "initiative" | "product" | "other";
export type SearchCoverage = {
  provider: "exa" | "perplexity";
  stage: "identity" | "activity";
  status: "returned_urls" | "no_results" | "unavailable";
};
export type Evidence = {
  id: string;
  url: string;
  publisher: string;
  passage: string;
  retrievedAt: string;
  publishedAt?: string;
  sha256: string;
};
export type CompanyFinding = {
  id: string;
  claim: string;
  evidenceIds: string[];
  category?: ActivityCategory;
  activityStatus?: "current" | "upcoming" | "ended" | "unconfirmed";
};
export type Proposal = {
  id: string;
  placement: string;
  action: string;
  destinationUrl?: string;
  capability: string;
  metric: string;
  buyer?: string;
  question: string;
  evidenceIds: string[];
  findingIds?: string[];
  condition?: string;
};
export type Brief = {
  company: string;
  domain?: string;
  asOf: string;
  decision: QualificationDecision["disposition"];
  summary: string;
  nextStep: string;
  channels: string[];
  evidence: Evidence[];
  findings?: CompanyFinding[];
  placementNames?: Record<string, string>;
  proposals: Proposal[];
  possibleUses?: Proposal[];
  gate?: QualificationDecision;
  durationMs: number;
  researchUsage?: { searchCalls: number; modelCalls: number; modelTokens: number; openedPages: number };
  searchCoverage?: SearchCoverage[];
  demo?: boolean;
  versions?: Record<string, string>;
};
export type Run = {
  id: string;
  input: string;
  effort: Effort;
  created_at: string;
  status: "queued" | "running" | "complete" | "failed";
  stage: string;
  result?: Brief | null;
};
