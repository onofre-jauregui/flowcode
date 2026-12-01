import { failureInfo, type Audit } from "../runs/audit";
import { z } from "zod";
import { capabilities, catalog, capabilityEvidence } from "../opportunities/catalog";
import { assessEligibility, QUALIFICATION_POLICY_VERSION, type CandidatePlacement } from "../qualification/policy";
import type { Brief, CompanyFinding, Effort, Evidence, Proposal, SearchCoverage } from "../runs/contracts";
import { documentedPlacements, type GroundedPlacement } from "./placement-evidence";
import { OutputLimitError, reasoningProvider, recoverPublisherPages, searchExa, searchPerplexity } from "./providers";
import { normalize, publicPage, PublisherReadError, sha256 } from "./public-page";

const promptVersion = "2026-12-01.17";
const identityPrompt = "Identify the one company explicitly represented on these pages. Return {chosen:number,name:string,quote:string} with the index into pages and an exact quote establishing the identity. For ambiguity or inadequate evidence return {chosen:-1,name:'',quote:''}. Do not use directories, media, or social platforms as the official company domain.";
const extractionPrompt = [
  "Extract up to five distinct public campaigns, products, initiatives or offers from the verified company's pages. Include a documented recurring in-person program even if the source is older. Distinguish the recurring program from a dated example or a historical edition.",
  "For each claim, write one short source-supported sentence with one exact contiguous quote under 240 characters. Use phrasing like 'the company describes a monthly in-store program' when its current status is uncertain. Keep the registration URL, hours, eligibility and other details out of the claim unless that same quote supports them. Put the audience's online action in the action field.",
  "Return {activities:[{claim,source,quote,category,channel,placement,action,status,endDate,feasibility,feasibilitySource,feasibilityQuote,deadline,fit}]}. Use zero-based source indices. Categories are campaign, initiative, product and other. Dates are YYYY-MM-DD or null. Status is ongoing, upcoming, ended or unknown. Upcoming or ended requires a supported date.",
  "Feasibility is open, closed or unknown. Use open only for evidence of permission or availability of the specific surface. Registration and an existing QR code alone do not establish permission. Set feasibilitySource:null and feasibilityQuote:'' when unknown. Describe the physical placement as a proposal. Use fit=true only for a described online action and real audience touchpoint. Skip unsupported claims.",
].join(" ");
const verificationPrompt = [
  "Independently verify each item against the exact supplied excerpts and company. Return {checks:[{index,claim,window,placement,fit}]}, all booleans except index.",
  "Score the claim and its window independently. An original first-party page describing a recurring program can support the attributed claim that the company describes the program, even when current dates or availability are unconfirmed. The publisher and context can establish attribution and timing. Each asserted activity detail still needs support in the exact excerpt. Do not reject a supported attributed claim solely because the window is unknown.",
  "Window requires evidence of the stated status. Placement requires evidence that this surface is available to use or closed, beyond proof that an event occurs or a code already exists. Fit requires a documented online action and a real physical audience touchpoint. Reject contradictions and do not infer dates.",
].join(" ");

const dateOnly = z.iso.date().nullable();
const identitySchema = z.object({ chosen: z.number().int(), name: z.string().max(180), quote: z.string().max(1000) });
const extractionSchema = z.object({ activities: z.array(z.object({
  claim: z.string().min(1).max(300), source: z.number().int().nonnegative(), quote: z.string().min(12).max(1000),
  category: z.enum(["campaign", "initiative", "product", "other"]).default("other"),
  channel: z.string().min(1).max(60), placement: z.string().max(100), action: z.string().max(120),
  status: z.enum(["ongoing", "upcoming", "ended", "unknown"]), endDate: dateOnly,
  feasibility: z.enum(["open", "closed", "unknown"]), feasibilitySource: z.number().int().nonnegative().nullable(),
  feasibilityQuote: z.string().max(1000), deadline: dateOnly, fit: z.boolean(),
})).max(10) });
const factualSchema = z.object({ activities: z.array(extractionSchema.shape.activities.element.pick({
  claim: true, source: true, quote: true, category: true, status: true, endDate: true,
})) });
const verificationSchema = z.object({ checks: z.array(z.object({
  index: z.number().int().nonnegative(), claim: z.boolean(), window: z.boolean(), placement: z.boolean(), fit: z.boolean(),
})).max(10) });

const applicationQuote = z.object({ page: z.number().int().nonnegative(), quote: z.string().min(12).max(500) });
const applicationSchema = z.object({ ideas: z.array(z.object({
  finding: z.number().int().nonnegative(), placement: z.string().min(3).max(150),
  action: z.string().min(8).max(260), touchpoint: applicationQuote,
  destination: applicationQuote.extend({ link: z.number().int().nonnegative().nullable().default(null) }),
})).max(3) });
const applicationPrompt = [
  "Design up to three possible uses of a dynamic QR code for the verified findings. Give priority to an in-person audience that can take a specific documented action such as registering for a recurring program or entering a promotion, ahead of general product information. Consider and retain earlier suggestions when they have evidence.",
  "Describe the concrete thing the proposed code would be printed or displayed on. A package label or a sign at the event entrance is a surface. A store or an event space by itself is only a location. A source can establish the setting while the label or sign remains a proposal. If an activity is for children, address the adults responsible for participating or signing up.",
  "Connect that surface to a relevant action. A product listing can establish a physical package and a separate first-party promotion page can establish an entry action for the same brand's shoppers. A first-party page describing a recurring in-store program and its registration link can support a proposed sign where adults encounter the program. Leave permission and unknown dates conditional. Skip concluded activities.",
  "Return each finding index, placement, action starting with Scan, and exact contiguous touchpoint and destination quotes. When a quote points to a registration or action link, use the supplied link index in destination.link. Use null when the source page itself supports the scan action. Match the action to the destination the visitor opens. A news article can support reading an announcement. For instructions, product selection or registration, prefer a customer-facing page that actually provides that service. Describe what someone can actually do from that URL. Never invent a URL, approved surface, or an ability to register, buy or enter. Return no idea where the evidence cannot support both sides.",
].join(" ");
const applicationReviewPrompt = [
  "Verify each proposed QR idea using its finding, two quoted passages, destination URL and as-of date. Require a specific proposed physical surface in a documented audience setting and a relevant online action. A venue without a named surface is insufficient. A proposed sign or packaging label requires permission. Separate first-party sources can show the setting and action.",
  "An invitation to submit details supports entering on the first-party entry page. A program page quoting its official registration link supports directing adults to that link. An article describing an action in a separate app supports reading about the action at the article URL. Opening the app or acting in it requires a documented link to the actual destination.",
  "Reject expired activities, unrelated sources, unsupported actions and duplicates. Leave unknown permission and activity status conditional. Return accepted zero-based idea indices.",
].join(" ");

type Page = Awaited<ReturnType<typeof publicPage>>;
type Activity = z.infer<typeof extractionSchema>["activities"][number];

function evidence(page: Page | undefined, rawQuote: string): Evidence | undefined {
  const passage = normalize(rawQuote);
  if (!page || passage.length < 12 || !page.text.includes(passage)) return;
  const publishedAt = page.publishedAt && Number.isFinite(Date.parse(page.publishedAt))
    ? new Date(page.publishedAt).toISOString() : undefined;
  return { id: sha256(page.url + "\n" + passage).slice(0, 24), url: page.url, publisher: page.publisher,
    passage, retrievedAt: page.retrievedAt, publishedAt, sha256: page.sha256 };
}

function website(input: string) {
  if (/^https?:\/\//i.test(input) || /^[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/[^\s]*)?$/i.test(input)) {
    const url = new URL(/^https?:\/\//i.test(input) ? input : "https://" + input);
    return "https://" + url.host + url.pathname;
  }
}

function hostName(value: string) {
  return new URL(value).hostname.replace(/^www\./u, "").replace(/\.$/u, "");
}

function onSite(url: string, domain: string) {
  const host = hostName(url);
  return host === domain || host.endsWith("." + domain);
}

function brandSearchDomain(host: string) {
  return host.replace(/^(?:corporate|newsroom|about|news|media|ir)\.(?=[^.]+\.(?:com|org|net|edu|gov)$)/u, "");
}

const endOfDay = (day: string) => Date.parse(day + "T23:59:59Z");
const horizon = 90 * 86_400_000;
const channelPlans = {
  quick: ["Brand site", "Public campaigns and events"],
  deep: ["Brand site", "Newsroom and campaigns", "Events and registration", "Retail, packaging and partners"],
};

const researchProviders = { searchExa, searchPerplexity, publicPage, reasoningProvider, recoverPublisherPages };

function rankedUrls(exa: string[], perplexity: string[], maximum: number) {
  const urls = new Set<string>();
  for (let rank = 0; rank < Math.max(exa.length, perplexity.length) && urls.size < maximum; rank++) {
    for (const candidate of [exa[rank], perplexity[rank]]) {
      if (!candidate || urls.size === maximum) continue;
      const url = new URL(candidate);
      if (url.protocol !== "https:") continue;
      url.hash = "";
      urls.add(url.href);
    }
  }
  return [...urls];
}

export async function investigate(
  companyInput: string,
  effort: Effort,
  onStage: (stage: string) => Promise<void>,
  providers: typeof researchProviders = researchProviders,
  audit: Audit = () => {},
): Promise<Brief> {
  const start = Date.now();
  const asOf = new Date(start).toISOString();
  const budget = AbortSignal.timeout(effort === "deep" ? 205_000 : 135_000);
  const sources = new Map<string, Evidence>();
  const findings = new Map<string, CompanyFinding>();
  const researchUsage = { searchCalls: 0, modelCalls: 0, modelTokens: 0, openedPages: 0 };
  const searchCoverage: SearchCoverage[] = [];
  const channels: string[] = [];
  let company = companyInput;
  let domain: string | undefined;
  const reasoner = providers.reasoningProvider();
  const ask = async <T>(prompt: string, data: unknown, schema: z.ZodType<T>) => {
    let limit = 8192;
    for (;;) {
      const call = ++researchUsage.modelCalls;
      const trace: Audit = (event, detail) => audit(event, { call, stage, detail });
      try {
        const reply = await reasoner.structured(prompt, data, schema, budget, trace, limit);
        researchUsage.modelTokens += reply.tokens;
        return reply.result;
      } catch (error) {
        trace("model.failed", failureInfo(error));
        if (!(error instanceof OutputLimitError)) throw error;
        researchUsage.modelTokens += error.tokens;
        if (limit === 16384 || budget.aborted) throw error;
        limit = 16384;
        trace("model.retry", { reason: "output_truncated", nextMaxTokens: limit });
      }
    }
  };
  const search = async (provider: SearchCoverage["provider"], stage: SearchCoverage["stage"], request: () => Promise<string[]>) => {
    researchUsage.searchCalls++;
    const report: SearchCoverage = { provider, stage, status: "unavailable" };
    searchCoverage.push(report);
    try {
      const urls = await request();
      report.status = urls.length ? "returned_urls" : "no_results";
      return urls;
    } catch {
      return [];
    }
  };
  async function exa(query: string, count: number, signal: AbortSignal, domains?: string[]) {
    const call = researchUsage.searchCalls;
    audit("search.request", { call, provider: "exa", query, count, domains, type: "auto" });
    try {
      let reportedUsd: number | undefined;
      const urls = await providers.searchExa(query, count, signal, domains, usd => { reportedUsd = usd; });
      audit("search.results", { call, urls, reportedUsd });
      return urls;
    } catch (error) { audit("search.failed", { call, ...failureInfo(error) }); throw error; }
  }
  async function queryPerplexity(query: string[], count: number, signal: AbortSignal) {
    const call = researchUsage.searchCalls;
    audit("search.request", { call, provider: "perplexity", query, count });
    try {
      const urls = await providers.searchPerplexity(query, count, signal);
      audit("search.results", { call, urls });
      return urls;
    } catch (error) { audit("search.failed", { call, ...failureInfo(error) }); throw error; }
  }
  const versions = { policy: QUALIFICATION_POLICY_VERSION, catalog: catalog.version, prompt: promptVersion, model: reasoner.model };
  const result = (fields: Pick<Brief, "decision" | "summary" | "nextStep" | "proposals" | "possibleUses" | "gate" | "placementNames">): Brief =>
    ({ ...fields, company, domain, asOf, channels, evidence: [...sources.values()], findings: [...findings.values()],
      durationMs: Date.now() - start, versions, researchUsage, searchCoverage: searchCoverage.filter((report, index) => {
        return searchCoverage.findIndex(other => other.provider === report.provider && other.stage === report.stage) === index;
      }).map(report => {
        const attempts = searchCoverage.filter(other => other.provider === report.provider && other.stage === report.stage);
        const status = attempts.some(item => item.status === "unavailable") ? "unavailable"
          : attempts.some(item => item.status === "returned_urls") ? "returned_urls" : "no_results";
        return { ...report, status };
      }) });
  const incomplete = (summary: string, nextStep: string) => result({ decision: "research_incomplete", summary, nextStep, proposals: [] });
  const fetchPages = async (urls: string[]) => {
    const selected = [...new Set(urls)];
    audit("pages.selected", { stage, urls: selected });
    const outcomes = await Promise.allSettled(selected.map(url => providers.publicPage(url, budget)));
    const pages = new Map<string, Page>();
    const timedOut: string[] = [];
    const indexed: string[] = [];
    outcomes.forEach((item, index) => {
      if (item.status === "fulfilled") {
        audit("page.fetched", { requested: selected[index], page: item.value, duplicate: pages.has(item.value.sha256) });
        researchUsage.openedPages++;
        pages.set(item.value.sha256, item.value);
      } else {
        const readError = item.reason instanceof PublisherReadError ? item.reason : undefined;
        audit("page.failed", { requested: selected[index], ...failureInfo(item.reason), reason: readError?.reason, status: readError?.status });
        if (readError && ![401, 404, 410, 451].includes(readError.status ?? 0)) indexed.push(selected[index]);
        if (item.reason instanceof Error && item.reason.name === "AbortError") timedOut.push(selected[index]);
      }
    });
    let recovered = 0;
    for (const [urls, maxAgeHours] of [[timedOut, 0], [indexed, -1]] as const) {
      if (!urls.length || budget.aborted) continue;
      audit("pages.recovery.request", { provider: "exa", urls, maxAgeHours });
      try {
        let reportedUsd: number | undefined;
        const copies = await providers.recoverPublisherPages(urls, budget, usd => { reportedUsd = usd; }, maxAgeHours);
        const count = new Set(copies.map(page => page.url)).size;
        recovered += count;
        for (const page of copies) {
          audit("page.fetched", { requested: page.url, provider: "exa", page, duplicate: pages.has(page.sha256) });
          pages.set(page.sha256, page);
        }
        researchUsage.openedPages += count;
        audit("pages.recovery.result", { recovered: count, reportedUsd, maxAgeHours });
      } catch (error) { audit("pages.recovery.failed", failureInfo(error)); }
    }
    return { pages: [...pages.values()], failed: outcomes.filter(item => item.status === "rejected").length - recovered };
  };

  let stage = "company identity";
  audit("run.started", { companyInput, effort, asOf, versions, auditVersion: 1, deployment: process.env.VERCEL_DEPLOYMENT_ID });
  try {
    const supplied = website(companyInput);
    const identityUrls = supplied ? [supplied] : rankedUrls(await search("exa", "identity", () =>
      exa(JSON.stringify(companyInput) + " official company website about", 5, budget)), [], 4);
    let identityPages = (await fetchPages(identityUrls)).pages;
    if (supplied && !identityPages.length && !budget.aborted) {
      const site = hostName(supplied);
      const official = await search("exa", "identity", () => exa(
        site + " official company website about us company history newsroom", 6, budget, [site, "*." + site]));
      const candidates = rankedUrls(official.filter(url => onSite(url, site) && url !== supplied), [], 4);
      identityPages = (await fetchPages(candidates)).pages.filter(page => onSite(page.url, site));
    }
    if (!identityPages.length) return incomplete("The original company site could not be confirmed.", "Check the company domain and try again.");
    const identity = await ask(identityPrompt, { input: companyInput, pages: identityPages.map(page => ({ ...page, text: page.text.slice(0, 3300) })) }, identitySchema);
    const original = identityPages[identity.chosen];
    const proof = evidence(original, identity.quote);
    audit("identity.decision", { identity, selectedUrl: original?.url, quoteMatched: Boolean(proof) });
    if (!original || !proof || !identity.name.trim()) return incomplete("The company identity is ambiguous or unsupported by the retrieved pages.", "Enter the company’s official domain.");
    company = identity.name;
    domain = hostName(original.url);
    sources.set(proof.id, proof);
    channels.push(channelPlans[effort][0]);
    await onStage("research");

    stage = "activity discovery";
    const brand = JSON.stringify(company);
    const queries = [
      brand + " " + domain + " recent upcoming campaigns product launches initiatives promotions announcements " + asOf.slice(0, 10),
      brand + " events sponsorship attendee registration expo venue signage",
      brand + " retail packaging promotions partnerships distribution store launches",
    ];
    const exaQuery = (query: string) => search("exa", "activity", () => exa(query, 8, budget));
    // An official subdomain can establish identity while the parent site hosts customer programs.
    const parent = identityPages.map(page => hostName(page.url)).find(host => domain!.endsWith("." + host));
    const site = brandSearchDomain(parent ?? domain);
    const [campaigns, products, programs, independent, perplexity] = await Promise.all([
      exaQuery(queries[0] + " events retail"),
      exaQuery(brand + " new customer experiences product lines store concepts launches company announcements"),
      search("exa", "activity", () => exa(brand + " recurring in-person customer and community programs activities free classes store workshops events schedules registration sign up participating locations", 6, budget, [site, "*." + site])),
      effort === "deep" ? exaQuery(brand + " sponsorships partnerships community activations events physical locations") : [],
      effort === "deep" ? search("perplexity", "activity", () => queryPerplexity(queries, 12, budget)) : [],
    ]);
    const baseline = rankedUrls(rankedUrls(campaigns, products, 8), programs.filter(url => onSite(url, site)), 8);
    const discovery = rankedUrls(independent, perplexity, 20);
    const links = effort === "quick" ? baseline
      : [...new Set([...baseline, ...discovery, ...rankedUrls(campaigns, products, 16)])].slice(0, 16);
    channels.push(...channelPlans[effort].slice(1));
    if (!links.length) return incomplete("Search did not find public activity pages to verify.", "Check the search status under Evidence and try again.");
    const retrieved = await fetchPages(links);
    const pages = [...new Map([original, ...retrieved.pages].map(page => [page.sha256, page])).values()];
    stage = "activity extraction";
    const batches: Page[][] = [];
    for (let offset = 0; offset < pages.length; offset += 3) batches.push(pages.slice(offset, offset + 3));
    const extracted = await Promise.allSettled(batches.map(async batch => {
      const input = { company, domain, asOf, pages: batch.map((page, source) => ({ source, url: page.url, text: page.text })) };
      let extraction;
      try {
        extraction = await ask(extractionPrompt, input, extractionSchema);
      } catch (error) {
        if (budget.aborted) throw error;
        const diagnostic = error instanceof Error && /^(Extract (validation|stopped):)/.test(error.message) ? error.message : error instanceof Error ? error.name : "unknown";
        console.warn(JSON.stringify({ event: "extraction_retry", diagnostic }));
        audit("extraction.facts_only", { pages: batch.map(p => p.url), diagnostic });
        const reduced = await ask("Extract up to four distinct public campaigns, initiatives or products. Each claim must be supported in full by one exact excerpt. Copy a short contiguous quote. Use zero-based source indices. Mark uncertain timing unknown. Favor sources from the company.", input, factualSchema);
        extraction = { activities: reduced.activities.map(fact => ({
          ...fact, channel: "", action: "", placement: "", fit: false, feasibility: "unknown" as const,
          feasibilityQuote: "", feasibilitySource: null, deadline: null,
        })) };
      }
      function locate(index: number, quote: string) {
        const cited = evidence(batch[index], quote);
        if (cited) return cited;
        const matches = batch.map(page => evidence(page, quote)).filter(item => item !== undefined);
        return matches.length === 1 ? matches[0] : undefined;
      }
      return extraction.activities.map(activity => ({
        activity, source: locate(activity.source, activity.quote),
        placement: activity.feasibilitySource === null ? undefined : locate(activity.feasibilitySource, activity.feasibilityQuote),
      }));
    }));
    const extractedRows = extracted.flatMap(row => row.status === "fulfilled" ? row.value : []);
    const unique = new Set<string>();
    const candidates = extractedRows.filter(row => {
      if (!row.source) { audit("claim.discard", { reason: "unmatched_quote", activity: row.activity }); return false; }
      const key = row.source.id + "/" + normalize(row.activity.claim.toLowerCase());
      if (unique.has(key)) { audit("claim.discard", { reason: "duplicate", key }); return false; }
      unique.add(key);
      return true;
    }).map((row, index) => ({ ...row, index }));
    stage = "evidence verification";
    await onStage("qualification");
    const verificationBatches = [];
    for (let offset = 0; offset < candidates.length; offset += 5) {
      const items = candidates.slice(offset, offset + 5).map(item => {
        const page = pages.find(page => page.url === item.source?.url);
        const position = page && item.source ? page.text.indexOf(item.source.passage) : -1;
        const context = page && position >= 0 ? page.text.slice(Math.max(0, position - 120), position + 360) : undefined;
        return { index: item.index, fact: item.activity, source: item.source, context, placementEvidence: item.placement };
      });
      verificationBatches.push(ask(verificationPrompt, { company, asOf, items }, verificationSchema));
    }
    const reviews = await Promise.allSettled(verificationBatches);
    const checks = reviews.flatMap(review => review.status === "fulfilled" ? review.value.checks : []);
    const facts = new Map<string, { fact: Activity; source: Evidence; timing?: Evidence; findingId: string }>();
    const placements: CandidatePlacement[] = [];

    for (const item of candidates) {
      const review = checks.find(check => check.index === item.index);
      audit("claim.verdict", { index: item.index, activity: item.activity, evidenceId: item.source?.id, review, reason: !review ? "missing_verdict" : !review.claim ? "rejected" : "verified" });
      if (!review?.claim || !item.source) continue;
      const fact = item.activity;
      sources.set(item.source.id, item.source);
      const claimId = sha256(normalize(fact.claim.toLowerCase())).slice(0, 24);
      const endsAt = fact.endDate ? endOfDay(fact.endDate) : null;
      const activityStatus: CompanyFinding["activityStatus"] = !review.window ? "unconfirmed"
        : fact.status === "ended" || (endsAt !== null && endsAt <= start) ? "ended"
        : fact.status === "ongoing" ? "current" : fact.status === "upcoming" && endsAt !== null ? "upcoming" : "unconfirmed";
      const finding = findings.get(claimId);
      if (finding) {
        if (!finding.evidenceIds.includes(item.source.id)) finding.evidenceIds.push(item.source.id);
        if (finding.category !== fact.category) finding.category = "other";
        if (finding.activityStatus !== activityStatus) finding.activityStatus = "unconfirmed";
      } else {
        findings.set(claimId, { id: claimId, claim: fact.claim, evidenceIds: [item.source.id], category: fact.category, activityStatus });
      }
      const id = sha256(normalize(fact.placement.toLowerCase()) + "/" + normalize(fact.action.toLowerCase())).slice(0, 16);
      if (facts.has(id)) {
        audit("placement.merged", { id, findingId: claimId, previousFinding: facts.get(id)?.findingId });
        const previous = facts.get(id)!;
        if (previous.fact.endDate !== fact.endDate || previous.fact.feasibility !== fact.feasibility) {
          const candidate = placements.find(entry => entry.id === id)!;
          candidate.activity = { state: "unknown" };
          candidate.timing = { state: "unknown" };
        }
        continue;
      }
      const timing = review.placement ? item.placement : undefined;
      facts.set(id, { fact, source: item.source, timing, findingId: claimId });
      if (timing) sources.set(timing.id, timing);
      const deadline = fact.deadline ? endOfDay(fact.deadline) : undefined;
      const evidenceIds = [item.source.id];
      let activity: CandidatePlacement["activity"] = { state: "unknown" };
      if (review.window && (fact.status === "ended" || (endsAt !== null && endsAt <= start))) activity = { state: "ruled_out", evidenceIds };
      else if (review.window && fact.status === "ongoing") activity = { state: "confirmed", audienceAction: fact.action, window: { kind: "ongoing" }, evidenceIds };
      else if (review.window && fact.status === "upcoming" && endsAt !== null && endsAt <= start + horizon) {
        activity = { state: "confirmed", audienceAction: fact.action, window: { kind: "dated", endsAt }, evidenceIds };
      }
      placements.push({
        id, activity,
        fit: review.fit && fact.fit && fact.placement.trim() && fact.action.trim() ? { state: "confirmed", capabilityId: capabilities[0].id } : { state: "unknown" },
        timing: timing && fact.feasibility === "open" ? { state: "confirmed", evidenceIds: [timing.id], deadline }
          : timing && fact.feasibility === "closed" ? { state: "ruled_out", evidenceIds: [timing.id] } : { state: "unknown" },
      });
    }

    const missingSearch = searchCoverage.some(attempt => attempt.status === "unavailable");
    const coverage = missingSearch || !retrieved.pages.length || retrieved.failed > 0 || extracted.some(batch => batch.status === "rejected") || reviews.some(batch => batch.status === "rejected") || (extractedRows.length > 0 && findings.size === 0) ? "incomplete" : "complete";
    const gate = assessEligibility({ id: sha256(asOf + company), coverage, sources: [...sources.values()], placements }, catalog, start, QUALIFICATION_POLICY_VERSION);
    audit("primary.gate", { inputs: placements, findingByPlacement: [...facts].map(([id, item]) => ({ id, finding: item.findingId })), gate });
    for (const placement of gate.placements) {
      for (const capability of capabilities) {
        if (placement.checks.fit.evidenceIds.includes(capability.evidenceId)) {
          sources.set(capability.evidenceId, capabilityEvidence(capability));
        }
      }
    }
    const leads = gate.placements.filter(item => item.disposition === "eligible")
      .sort((left, right) => (facts.get(left.placementId)?.fact.deadline ?? "9999").localeCompare(facts.get(right.placementId)?.fact.deadline ?? "9999"))
      .slice(0, 3);
    function toUse(placementId: string, condition?: string): Proposal {
      const { fact, source, timing, findingId } = facts.get(placementId)!;
      const offer = capabilities[0];
      return { id: placementId, placement: fact.placement, action: fact.action, capability: offer.statement, metric: offer.metric,
        question: "Which cited activity and audience action support this use?",
        findingIds: [findingId], condition,
        evidenceIds: [...new Set([source.id, ...(timing ? [timing.id] : []), offer.evidenceId])] };
    }
    const proposals = leads.map(item => toUse(item.placementId));
    const possibleUses = gate.placements.filter(({ checks }) => checks.activity.state === "confirmed"
      && checks.fit.state === "confirmed" && checks.timing.state === "unknown")
      .slice(0, 3 - proposals.length).map(item => toUse(item.placementId, "Proposed application. Confirm permission to use this placement."));
    const represented = new Set([...proposals, ...possibleUses].flatMap(use => use.findingIds));
    function addConditionalUse(item: GroundedPlacement) {
      const skip = represented.has(item.finding.id) ? "already_represented" : possibleUses.length + proposals.length >= 3 ? "report_limit" : undefined;
      audit("application.selection", { finding: item.finding.id, placement: item.placement, reason: skip ?? "accepted" });
      if (skip) return;
      const relatedFindings = [...findings.values()].filter(finding => finding.evidenceIds.some(id => {
        const source = sources.get(id);
        return source && [item.touchpoint, item.destination].some(proof => proof.url === source.url
          && (proof.passage.includes(source.passage) || source.passage.includes(proof.passage)));
      }));
      const findingIds = [...new Set([item.finding.id, ...relatedFindings.map(finding => finding.id)])];
      findingIds.forEach(id => represented.add(id));
      const capability = capabilities[0];
      for (const source of [item.touchpoint, item.destination, capabilityEvidence(capability)]) sources.set(source.id, source);
      possibleUses.push({ id: sha256(item.finding.id + item.action).slice(0, 16), placement: item.placement,
        action: item.action, destinationUrl: item.destinationUrl, capability: capability.statement, metric: capability.metric,
        question: "Which audience action would the code support?", findingIds,
        condition: item.finding.activityStatus === "unconfirmed"
          ? "Confirm the activity is still available and get permission to use this placement."
          : "Confirm permission to use this placement at the selected location or on the selected material.",
        evidenceIds: [...new Set([...item.finding.evidenceIds, item.touchpoint.id, item.destination.id, capability.evidenceId])] });
    }
    const documented = documentedPlacements([...findings.values()], pages, sources, url => onSite(url, site), evidence);
    audit("primary.documented", { candidates: documented, proposals, possibleUses });
    for (const item of documented) {
      addConditionalUse(item);
    }
    const available = [...findings.values()].filter(f => f.activityStatus !== "ended" && !represented.has(f.id));
    const remaining = 3 - proposals.length - possibleUses.length;
    stage = "application generation";
    audit("application.input", { remaining, available: available.map(f => f.id), expiredBudget: budget.aborted });
    if (remaining > 0 && available.length > 0 && !budget.aborted) {
      try {
        const generate = async () => {
          // Keep the context around each verified excerpt, including nearby descriptions of online actions.
          const material = pages.map((page, index) => {
            const passages = available.flatMap(f => f.evidenceIds).map(id => sources.get(id))
              .filter(item => item?.url === page.url);
            const windows = new Set<string>();
            for (const item of passages) {
              if (!item) continue;
              const position = page.text.indexOf(item.passage);
              if (position >= 0) windows.add(page.text.slice(Math.max(0, position - 900), position + item.passage.length + 1500));
            }
            const passagesOnPage = windows.size ? [...windows] : [page.text];
            const links = page.links?.flatMap(({ url, label, context }, link) => {
              const actionContext = /^register\b|\bsign up\b|\bregister (?:now|here|at|for)\b|\bRSVP\b|\b(?:book|reserve) (?:a|your)\b/i;
              const nearby = passagesOnPage.some(passage => passage.includes(context) || passage.includes(label));
              return nearby || (passages.length > 0 && actionContext.test(context)) ? [{ link, url, label, context }] : [];
            }) ?? [];
            return { index, url: page.url, passages: passagesOnPage, links };
          });
          const draft = await ask(applicationPrompt, { company, asOf, findings: available.map((f, index) => ({
            index, claim: f.claim, timing: f.activityStatus,
            suggestions: [...facts.values()].filter(item => item.findingId === f.id && item.fact.placement.trim() && item.fact.action.trim())
              .map(item => ({ placement: item.fact.placement, action: item.fact.action })).slice(0, 2),
          })), pages: material }, applicationSchema);
          audit("application.draft", { ideas: draft.ideas });
          const grounded = draft.ideas.flatMap((idea, index) => {
            const finding = available[idea.finding];
            const touchpoint = evidence(pages[idea.touchpoint.page], idea.touchpoint.quote);
            const destinationPage = pages[idea.destination.page];
            const destination = evidence(destinationPage, idea.destination.quote);
            if (!finding || !touchpoint || !destination) {
              audit("application.discard", { index, finding: finding?.id, findingMatched: Boolean(finding), touchpointQuoteMatched: Boolean(touchpoint), destinationQuoteMatched: Boolean(destination) });
              return [];
            }
            const link = idea.destination.link === null ? undefined : destinationPage.links?.[idea.destination.link];
            if (idea.destination.link !== null && (!link || !(link.context.includes(destination.passage) || destination.passage.includes(link.label)))) {
              audit("application.discard", { index, finding: finding.id, reason: "destination_link_mismatch" }); return [];
            }
            return [{ finding, placement: idea.placement, action: idea.action, touchpoint, destination,
              destinationUrl: link?.url ?? destination.url }];
          });
          if (grounded.length) {
            const review = await ask(applicationReviewPrompt, { company, asOf, ideas: grounded.map((item, index) => ({
              index, claim: item.finding.claim, placement: item.placement, action: item.action,
              touchpoint: item.touchpoint, destination: item.destination, destinationUrl: item.destinationUrl })) },
            z.object({ accepted: z.array(z.number().int().nonnegative()).max(3) }));
            audit("application.review", { candidates: grounded.map(item => ({ finding: item.finding.id, placement: item.placement })), accepted: review.accepted });
            for (const index of new Set(review.accepted)) {
              const item = grounded[index];
              if (item) addConditionalUse(item);
            }
          }
        };
        await generate();
        // When the first pass has no supported use, look for the missing customer destination.
        if (!possibleUses.length && !proposals.length && !budget.aborted) {
          const audience = /\b(store|stores|repair|trade-in|event|workshop|packaging|attendees|shoppers|members)\b/i;
          const ranked = [...available].sort((a, b) => Number(audience.test(b.claim)) - Number(audience.test(a.claim)));
          const queries = ranked.slice(0, 2).map(f => company + " " + f.claim + " official customer page details locations how to participate");
          const targets = await Promise.all(queries.map(query => search("exa", "activity", () =>
            exa(query, 4, budget, [site, "*." + site]))));
          const known = new Set(pages.map(page => page.url));
          const urls = rankedUrls(targets[0] ?? [], targets[1] ?? [], 8).filter(url => onSite(url, site) && !known.has(url)).slice(0, 4);
          const extra = urls.length ? (await fetchPages(urls)).pages.filter(page => onSite(page.url, site)) : [];
          audit("application.destination_search", { queries, urls, opened: extra.map(page => page.url) });
          if (extra.length && !budget.aborted) {
            pages.push(...extra);
            await generate();
          }
        }
      } catch (error) {
        audit("application.failed", failureInfo(error));
        console.warn(JSON.stringify({ event: "application_stage_unavailable" }));
      }
    }
    // A first-party article is itself a verified destination for an informational scan.
    // Restrict this fallback to consumer-facing activities whose cited text establishes a physical setting.
    audit("fallback.decision", { entered: proposals.length + possibleUses.length === 0 && Boolean(domain), proposals: proposals.length, possibleUses: possibleUses.length, domain });
    if (proposals.length + possibleUses.length === 0 && domain) {
      const officialHost = domain.replace(/^(corporate|newsroom|about|news)\./, "");
      const usedPages = new Set<string>();
      for (const finding of available) {
        const findingSources = finding.evidenceIds.map(id => sources.get(id)).filter(item => item !== undefined);
        const existingScan = finding.activityStatus === "current" && [
          ...findingSources,
          ...[...facts.values()].filter(item => item.findingId === finding.id && item.timing).map(item => item.timing!),
        ].filter(item => !usedPages.has(item.url)).find(item => {
          const host = new URL(item.url).hostname;
          return (host === officialHost || host.endsWith("." + officialHost))
            && /scan (?:a |the )?QR code/i.test(item.passage) && /in-store|at (?:the |a )?(?:store|venue)|on.site/i.test(item.passage);
        });
        if (existingScan) {
          const capability = capabilities[0];
          sources.set(capability.evidenceId, capabilityEvidence(capability));
          possibleUses.push({ id: sha256("documented-scan/" + existingScan.url).slice(0, 16),
            placement: "Existing in-store QR signage", action: "Keep the existing shopper destination and use a distinct tracked code for each sign to compare scans.",
            capability: capability.statement, metric: "Scans by sign.", findingIds: [finding.id],
            condition: "Confirm that a tracked redirect opens the same experience on customers’ phones.",
            question: "Which signs generate the most scans?",
            evidenceIds: [...new Set([...finding.evidenceIds, existingScan.id, capability.evidenceId])] });
          usedPages.add(existingScan.url);
          if (possibleUses.length === 2) break;
          continue;
        }
        const source = finding.evidenceIds.map(id => sources.get(id)).find(item => {
          if (!item || usedPages.has(item.url)) return false;
          const host = new URL(item.url).hostname;
          const physical = /\b(in stores?|in-store|at (?:participating |select )?stores|in (?:more than |over )?[\d,+]+ (?:[\w’-]+ )?stores|tree lot|in-person workshop)\b/i.test(item.passage);
          const actionable = /\b(launch(?:es|ed|ing)?|offer(?:s|ed)?|shop(?:ping)?|rolls? out|purchas(?:e|ed)|save|assortment|workshops?|collection|discount|explore)\b/i.test(item.passage);
          audit("fallback.passage", { finding: finding.id, source: item.id, official: host === officialHost || host.endsWith("." + officialHost), physical, actionable, status: finding.activityStatus });
          return (host === officialHost || host.endsWith("." + officialHost)) && physical && (finding.activityStatus === "current" || actionable);
        });
        if (!source) continue;
        const page = pages.find(page => page.url === source.url);
        if (!page?.headline || (finding.activityStatus === "unconfirmed" &&
            !/\b(launch(?:es|ed|ing)?|assortment|collection|rolls? out)\b/i.test(source.passage))) continue;
        const capability = capabilities[0];
        sources.set(capability.evidenceId, capabilityEvidence(capability));
        const placement = /tree lot/i.test(source.passage) ? "Proposed sign at the tree lot"
          : /workshop/i.test(source.passage) ? "Proposed sign at the in-person workshop" : "Proposed in-store sign for the cited activity";
        possibleUses.push({ id: sha256("article/" + source.url).slice(0, 16), placement,
          action: "Scan to read “" + page.headline + "” on the company’s website.",
          capability: capability.statement, metric: "Scans by placement.",
          question: "Which details would visitors want to read on their phone?", findingIds: [finding.id],
          condition: "Confirm the activity is available at the selected location.",
          evidenceIds: [source.id, capability.evidenceId] });
        usedPages.add(source.url);
        if (possibleUses.length === 2) break;
      }
    }
    const relevant = facts.get(leads[0]?.placementId ?? gate.placements.find(item => item.disposition === "ask_first")?.placementId ?? "")?.fact;
    const summary = relevant?.claim ?? [...facts.values()].map(item => item.fact.claim).slice(0, 2).join(" ");
    const nextStep = gate.disposition === "reach_out" ? proposals[0].question
      : gate.disposition === "ask_first" ? gate.placements.find(item => item.disposition === "ask_first")!.question!
      : gate.disposition === "hold" ? "Revisit when a public launch, event, or new placement is announced."
      : "Check the original sources or run a deeper search before using this brief.";
    const placementNames = Object.fromEntries([...facts].map(([id, item]) => [id, item.fact.placement]));
    return result({ decision: gate.disposition, summary: summary || (coverage === "complete" ? "The sources reviewed did not establish a current placement." : "Research did not establish whether any placement qualifies."), nextStep, proposals, possibleUses, gate, placementNames });
  } catch (error) {
    if (error instanceof Error && error.name === "LeaseLost") throw error;
    console.warn(JSON.stringify({ event: "research_stage_failed", stage, error: error instanceof Error && /^(Identify|Extract|Independently) (stopped|validation):/.test(error.message) ? error.message : error instanceof Error ? error.name : "unknown" }));
    return incomplete(budget.aborted ? "Research reached its time budget." : `Research stopped during ${stage}.`, "Review the sources collected and start a fresh investigation if the gap matters.");
  }
}
