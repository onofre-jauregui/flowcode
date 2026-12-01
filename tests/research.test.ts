import { expect, test } from "bun:test";
import { OutputLimitError } from "../lib/research/providers";
import { investigate } from "../lib/research/collect";
import { documentedPlacements } from "../lib/research/placement-evidence";
import { sha256, PublisherReadError } from "../lib/research/public-page";
import type { CompanyFinding, Effort } from "../lib/runs/contracts";

const root = "https://example.com/";
const programs = "https://example.com/workshops";
const identity = "Example Stores operates neighborhood hardware stores.";
const passage = "Example Stores offers ongoing workshops with online registration.";
const timing = "Store managers can add signs at the workshop registration desk.";
const activity = {
  claim: passage, source: 1, quote: passage, category: "initiative", channel: "Retail",
  placement: "Workshop registration desk", action: "Register for a workshop",
  buyer: "Retail operations", status: "ongoing", endDate: null,
  feasibility: "open", feasibilitySource: 1, feasibilityQuote: timing, deadline: null, fit: true,
};

function fixture({ quote = passage, unavailable = false, editable = true, perplexityUnavailable = false, invalidExtraction = false, touchpointQuote = timing, sourcePassage = passage, fit = true, placementQuote = timing, blockedHomepage = false, indexedIdentity = false, identityTimeout = false, destinationRecovery = false, truncate = false } = {}) {
  const answers: unknown[] = [
    { chosen: 0, name: "Example Stores", quote: identity },
    ...(invalidExtraction ? [{ activities: [{ source: -1 }] }] : []),
    { activities: [{ ...activity, fit, feasibilityQuote: placementQuote, claim: sourcePassage, quote: quote === passage ? sourcePassage : quote }] },
    { checks: [{ index: 0, claim: true, window: true, placement: editable, fit }] },
    ...(destinationRecovery ? [{ ideas: [] }] : []),
    { ideas: [{ finding: 0, placement: "Workshop desk", action: "Scan to register for a workshop.",
      touchpoint: { page: 1, quote: touchpointQuote }, destination: { page: destinationRecovery ? 2 : 1, quote: passage } }] },
    { accepted: [0] },
  ];
  const stages: string[] = [];
  const searchCalls: { provider: string; query: string | string[]; maximum: number; domains?: string[] }[] = [];
  const openedUrls: string[] = [];
  const providers: NonNullable<Parameters<typeof investigate>[3]> = {
    async searchExa(query, maximum, _budget, domains) {
      searchCalls.push({ provider: "exa", query, maximum, domains });
      if (destinationRecovery && query.includes("official customer page")) return [root + "register"];
      if (unavailable) throw new Error("Search unavailable");
      if (blockedHomepage && query.includes("official company website")) return ["https://example.com.other.org/about", "https://about.example.com/"];
      return query.includes("official company website") ? [root] : [programs];
    },
    async searchPerplexity(query, maximum) {
      searchCalls.push({ provider: "perplexity", query, maximum });
      if (perplexityUnavailable) throw new Error("Search unavailable");
      return [programs + "#overview", "https://example.com/events"];
    },
    async recoverPublisherPages(urls, _budget, _report, maxAgeHours) {
      expect(maxAgeHours).toBe(indexedIdentity ? -1 : 0);
      expect(urls).toEqual([root]);
      return [{ headline: "Example Stores", url: root, publisher: "example.com", text: identity,
        sha256: sha256(identity), retrievedAt: new Date().toISOString(), publishedAt: null }];
    },
    async publicPage(url) {
      if (indexedIdentity && url === root) throw new PublisherReadError("unreadable_response", 403);
      if (identityTimeout && url === root) throw new DOMException("Timed out", "AbortError");
      openedUrls.push(url);
      if (blockedHomepage && url === root) throw new Error("Home page unavailable");
      const text = url === root || url === "https://about.example.com/" ? identity : url === root + "register" ? "Official enrollment. " + passage : url === programs ? sourcePassage + " " + placementQuote : "Example Stores events page.";
      return { headline: "Workshops at Example Stores", url, publisher: "Example Stores", text, sha256: sha256(text), retrievedAt: "2026-11-23T09:00:00Z", publishedAt: null };
    },
    reasoningProvider: () => ({
      model: "test-model",
      async structured(purpose, _input, schema, _signal, _audit, maxTokens) {
        if (truncate && maxTokens === 8192) throw new OutputLimitError(purpose.split(" ")[0], 9000);
        return { result: schema.parse(answers.shift()), tokens: 5 };
      },
    }),
  };
  return {
    stages,
    searchCalls,
    openedUrls,
    run: (input = root, effort: Effort = "quick") => investigate(input, effort, async stage => { stages.push(stage); }, providers),
  };
}

test("research carries captured and capability evidence into a qualified proposal", async () => {
  const { run, stages } = fixture();
  const brief = await run();
  expect(brief.decision).toBe("reach_out");
  expect(brief.proposals).toHaveLength(1);
  expect(brief.findings?.[0]).toMatchObject({ category: "initiative", activityStatus: "current" });
  expect(brief.proposals[0].findingIds).toEqual([brief.findings![0].id]);
  expect(brief.proposals[0].evidenceIds).toHaveLength(3);
  expect(brief.proposals[0].evidenceIds.every(id => brief.evidence.some(source => source.id === id))).toBe(true);
  expect(brief.researchUsage).toEqual({ searchCalls: 3, modelCalls: 3, modelTokens: 15, openedPages: 2 });
  expect(stages).toEqual(["research", "qualification"]);
});

test("the verified finding and fit sources survive an unknown placement window", async () => {
  const brief = await fixture({ editable: false }).run();
  expect(brief.decision).toBe("ask_first");
  expect(brief.proposals).toEqual([]);
  expect(brief.findings?.map(finding => finding.claim)).toEqual([passage]);
  expect(brief.possibleUses).toHaveLength(1);
  expect(brief.possibleUses?.[0]).toMatchObject({ findingIds: [brief.findings![0].id], condition: expect.stringContaining("Proposed application") });
  expect(brief.possibleUses?.[0].evidenceIds.every(id => brief.evidence.some(source => source.id === id))).toBe(true);
  const placement = brief.gate!.placements[0];
  expect(brief.placementNames?.[placement.placementId]).toBe(activity.placement);
  expect(placement.checks.timing.state).toBe("unknown");
  for (const id of [...brief.findings![0].evidenceIds, ...placement.checks.fit.evidenceIds]) {
    expect(brief.evidence.some(source => source.id === id)).toBe(true);
  }
});

test("a missing quoted passage never qualifies the proposal", async () => {
  const { run } = fixture({ quote: "Unsupported claim about a different campaign." });
  const brief = await run();
  expect(brief.decision).toBe("research_incomplete");
  expect(brief.proposals).toEqual([]);
  expect(brief.evidence.map(source => source.passage)).toEqual([identity]);
  expect(brief.researchUsage?.modelCalls).toBe(2);
});

test("an unavailable search retains identity evidence without inferring a hold", async () => {
  const { run } = fixture({ unavailable: true });
  const brief = await run();
  expect(brief.decision).toBe("research_incomplete");
  expect(brief.company).toBe("Example Stores");
  expect(brief.proposals).toEqual([]);
  expect(brief.evidence.map(source => source.passage)).toEqual([identity]);
});

test("Quick uses Exa for name lookup and activity and never calls Perplexity", async () => {
  const { run, searchCalls } = fixture({ perplexityUnavailable: true });
  const brief = await run("Example Stores");
  expect(searchCalls.map(({ provider, maximum }) => [provider, maximum])).toEqual([["exa", 5], ["exa", 8], ["exa", 8], ["exa", 6]]);
  expect(brief.searchCoverage).toEqual([
    { provider: "exa", stage: "identity", status: "returned_urls" },
    { provider: "exa", stage: "activity", status: "returned_urls" },
  ]);
  expect(brief.decision).toBe("reach_out");
});

test("an unreadable supplied homepage uses only verified same-site identity pages", async () => {
  const { run, searchCalls, openedUrls } = fixture({ blockedHomepage: true });
  const brief = await run(root);
  expect(brief.company).toBe("Example Stores");
  expect(brief.domain).toBe("about.example.com");
  expect(brief.evidence.some(item => item.url === "https://about.example.com/" && item.passage === identity)).toBe(true);
  expect(searchCalls[0].domains).toEqual(["example.com", "*.example.com"]);
  expect(openedUrls).not.toContain("https://example.com.other.org/about");
});

test("Deep uses both providers and fetches a shared result once", async () => {
  const { run, searchCalls, openedUrls } = fixture();
  const brief = await run(root, "deep");
  expect(searchCalls.map(({ provider, maximum }) => [provider, maximum])).toEqual([["exa", 8], ["exa", 8], ["exa", 6], ["exa", 8], ["perplexity", 12]]);
  expect(searchCalls[4].query).toHaveLength(3);
  expect(openedUrls).toEqual([root, programs, "https://example.com/events"]);
  expect(brief.searchCoverage?.map(attempt => attempt.status)).toEqual(["returned_urls", "returned_urls"]);
  expect(brief.gate?.coverage).toBe("complete");
});

test("Deep preserves findings and flags incomplete coverage if Perplexity is unavailable", async () => {
  const brief = await fixture({ perplexityUnavailable: true, editable: false }).run(root, "deep");
  expect(brief.searchCoverage?.[1]).toEqual({ provider: "perplexity", stage: "activity", status: "unavailable" });
  expect(brief.gate?.coverage).toBe("incomplete");
  expect(brief.findings?.[0].claim).toBe(passage);
  expect(brief.proposals).toHaveLength(0);
});

test("an invalid activity batch retries factual extraction and keeps verified evidence", async () => {
  const brief = await fixture({ invalidExtraction: true }).run();
  expect(brief.findings?.map(finding => finding.claim)).toEqual([passage]);
  expect(brief.researchUsage?.modelCalls).toBe(6);
  expect(brief.possibleUses?.[0].action).toBe("Scan to register for a workshop.");
  expect(brief.possibleUses?.[0].evidenceIds.every(id => brief.evidence.some(source => source.id === id))).toBe(true);
  expect(brief.proposals).toEqual([]);
});

test("a proposed use with an invented physical touchpoint quote is discarded", async () => {
  const brief = await fixture({ invalidExtraction: true, touchpointQuote: "There is a promotional stand in the foyer." }).run();
  expect(brief.findings).toHaveLength(1);
  expect(brief.possibleUses).toEqual([]);
});

test("a proposed use can join separately cited packaging and entry evidence", async () => {
  const bag = "https://example.com/products/trail-mix";
  const offer = "https://example.com/giveaway";
  const entry = "https://example.com/giveaway/enter";
  const bagText = "Example Stores sells trail mix in resealable snack bags.";
  const offerText = "Enter the giveaway for a chance to win Example Stores snacks.";
  const texts = new Map([[root, identity], [bag, bagText], [offer, offerText]]);
  const answers: unknown[] = [
    { chosen: 0, name: "Example Stores", quote: identity },
    { activities: [
      { ...activity, source: 2, claim: offerText, quote: offerText, status: "unknown", category: "campaign",
        placement: "On the snack bag", action: "Enter the giveaway", feasibility: "unknown", feasibilitySource: null, feasibilityQuote: "" },
      { ...activity, source: 1, claim: bagText, quote: bagText, status: "unknown", category: "product",
        placement: "", action: "", feasibility: "unknown", feasibilitySource: null, feasibilityQuote: "", fit: false },
    ] },
    { checks: [0, 1].map(index => ({ index, claim: true, window: false, placement: false, fit: false })) },
    { ideas: [{ finding: 0, placement: "On the snack bag", action: "Scan to enter the giveaway.",
      touchpoint: { page: 1, quote: bagText }, destination: { page: 2, quote: offerText, link: 0 } }] },
    { accepted: [0] },
  ];
  const brief = await investigate(root, "quick", async () => {}, {
    async recoverPublisherPages() { return []; },
    async searchExa() { return [bag, offer]; },
    async searchPerplexity() { throw new Error("Quick uses Exa"); },
    async publicPage(url) {
      const text = texts.get(url)!;
      return { headline: "Example Stores", url, publisher: "Example Stores", text, sha256: sha256(text),
        retrievedAt: "2026-11-23T09:00:00Z", publishedAt: null,
        links: url === offer ? [{ url: entry, label: "Enter the giveaway", context: offerText }] : [] };
    },
    reasoningProvider: () => ({
      model: "test-model",
      async structured(purpose, input, schema) {
        if (purpose.startsWith("Design")) {
          expect(input).toMatchObject({ findings: [{ suggestions: [{ placement: "On the snack bag" }] }, { suggestions: [] }] });
        }
        return { result: schema.parse(answers.shift()), tokens: 5 };
      },
    }),
  });
  const use = brief.possibleUses?.[0];
  expect(use).toMatchObject({ placement: expect.stringContaining("product packaging"), destinationUrl: entry, condition: expect.stringContaining("permission") });
  expect(brief.evidence.filter(item => use?.evidenceIds.includes(item.id)).map(item => item.url)).toContain(bag);
  expect(brief.evidence.filter(item => use?.evidenceIds.includes(item.id)).map(item => item.url)).toContain(offer);
  expect(use?.findingIds).toEqual(brief.findings?.map(finding => finding.id));
  expect(brief.proposals).toEqual([]);
});

test("a recurring program needs both a real location and a first-party registration link", () => {
  const url = "https://example.com/community-classes";
  const signup = "https://example.com/community-classes/register";
  const quote = "Our monthly in-person community sessions welcome local families.";
  const entry = "Register now for the next monthly community session.";
  const page = { headline: "Community classes", url, publisher: "Example Stores", publishedAt: null,
    retrievedAt: "2026-11-30T12:00:00Z", text: `${quote} ${entry}`, sha256: sha256(quote + entry),
    links: [{ url: signup, label: "Register now", context: entry }] };
  const evidence = { id: "activity", url, publisher: page.publisher, passage: quote,
    retrievedAt: page.retrievedAt, sha256: page.sha256 };
  const finding = { id: "one", claim: quote, category: "initiative", activityStatus: "unconfirmed", evidenceIds: [evidence.id] } as const;
  const place = (activity: CompanyFinding = { ...finding, evidenceIds: [evidence.id] }, original = page) => documentedPlacements(
    [activity], [original], new Map([[evidence.id, evidence]]), target => new URL(target).hostname === "example.com",
    (source, span) => source.text.includes(span) ? { ...evidence, id: sha256(span), passage: span.trim() } : undefined,
  );
  expect(place()[0]).toMatchObject({ destinationUrl: signup, placement: expect.stringContaining("parents and caregivers") });
  expect(place({ ...finding, activityStatus: "ended", evidenceIds: [evidence.id] })).toEqual([]);
  expect(place(undefined, { ...page, links: [{ ...page.links[0], url: "https://other.example/register" }] })).toEqual([]);
  expect(place(undefined, { ...page, text: page.text.replace("in-person", "online") })).toEqual([]);
});

test("an original article can support a read-only application for a documented physical program", async () => {
  const brief = await fixture({ invalidExtraction: true, touchpointQuote: "An invented physical touchpoint.",
    sourcePassage: "Example Stores offers an in-person workshop for customers in stores." }).run();
  expect(brief.possibleUses).toHaveLength(1);
  expect(brief.possibleUses?.[0].action).toContain("Scan to read");
  expect(brief.possibleUses?.[0].findingIds).toEqual([brief.findings![0].id]);
});

test("a verified existing in-store QR interaction can support conditional sign-level measurement", async () => {
  const brief = await fixture({ fit: false, touchpointQuote: "An invented touchpoint.",
    placementQuote: "Customers can scan a QR code on in-store signage to access workshop registration." }).run();
  expect(brief.possibleUses?.[0].placement).toBe("Existing in-store QR signage");
  expect(brief.possibleUses?.[0].condition).toContain("same experience");
  expect(brief.possibleUses?.[0].evidenceIds).toHaveLength(3);
});

test("a verified current tree lot supports reading its official guide even without an offer verb", async () => {
  const brief = await fixture({ invalidExtraction: true, touchpointQuote: "An invented touchpoint.",
    sourcePassage: "Example Stores is expanding its seasonal tree lot experience to more than 600 stores." }).run();
  expect(brief.possibleUses?.[0].placement).toBe("Proposed sign at the tree lot");
});

test("every research stage recovers from a truncated response and accounts for both attempts", async () => {
  const brief = await fixture({ truncate: true }).run();
  expect(brief.proposals).toHaveLength(1);
  expect(brief.researchUsage?.modelCalls).toBe(6);
  expect(brief.researchUsage?.modelTokens).toBe(27015);
});


test("an original page recovered after a timeout can establish the company and support a cited report", async () => {
  const brief = await fixture({ identityTimeout: true }).run("Example Stores");
  expect(brief.domain).toBe("example.com");
  expect(brief.findings).toHaveLength(1);
  expect(brief.evidence.some(item => item.url === root && item.passage === identity)).toBe(true);
});


test("an empty first draft triggers a targeted official source search before a second verified draft", async () => {
  const { run, searchCalls } = fixture({ destinationRecovery: true, invalidExtraction: true });
  const brief = await run();
  expect(searchCalls.some(call => call.domains?.includes("example.com") && String(call.query).includes(passage))).toBe(true);
  expect(brief.possibleUses?.[0]?.destinationUrl).toBe(root + "register");
});

test("public indexed publisher text supports identity after an unreadable direct response", async () => {
  expect((await fixture({ indexedIdentity: true }).run()).domain).toBe("example.com");
});
