import type { CompanyFinding, Evidence } from "../runs/contracts";
import type { publicPage } from "./public-page";

type Page = Awaited<ReturnType<typeof publicPage>>;

export type GroundedPlacement = {
  finding: CompanyFinding;
  placement: string;
  action: string;
  touchpoint: Evidence;
  destination: Evidence;
  destinationUrl: string;
};

const physicalProgram = /[^.!?]{0,100}\b(?:in[- ]store|in[- ]person|at (?:your|our|a|the|participating) (?:store|venue|location))\b[^.!?]{0,125}/i;
const recurrence = /\b(?:monthly|weekly|recurring|year[- ]round|every (?:month|week|Saturday|Sunday))\b/i;
const registration = /\b(?:register (?:now|at|here|for|online)|sign up (?:now|at|here|for|online)|RSVP (?:now|at|here|for|online))\b/i;
const entryInvitation = /\b(?:enter|submit|fill (?:in|out)|pop in)\b.{0,115}\b(?:giveaway|sweepstakes|contest|chance to win)\b/i;
const closed = /\b(?:registration|entries|entry|promotion) (?:is |has |have |are )?(?:now )?(?:closed|ended|expired)\b/i;

export function documentedPlacements(
  findings: CompanyFinding[],
  pages: Page[],
  sourceById: Map<string, Evidence>,
  official: (url: string) => boolean,
  quote: (page: Page, text: string) => Evidence | undefined,
): GroundedPlacement[] {
  const originalEvidence = (finding: CompanyFinding) => finding.evidenceIds.flatMap(id => {
    const source = sourceById.get(id);
    return source && official(source.url) ? [source] : [];
  });
  const live = findings.filter(finding => finding.activityStatus !== "ended");
  const packaged = live.filter(finding => finding.category === "product").flatMap(originalEvidence)
    .filter(source => /\b(?:packaging|snack bags?|pouches?|bottles?|cartons?|multipacks?)\b|\d+ bags\b/i.test(source.passage));

  return live.flatMap(finding => {
    const sources = originalEvidence(finding);
    if (finding.category === "campaign" && packaged.length === 1) {
      const destination = sources.find(source => entryInvitation.test(source.passage) && !closed.test(source.passage));
      if (destination) {
        const page = pages.find(item => item.url === destination.url);
        const entry = page?.links?.find(link => official(link.url) && /\b(?:enter|submit)\b/i.test(link.label)
          && link.context.includes(destination.passage));
        return [{ finding, placement: "Proposed QR label on the product packaging",
          action: "Scan to enter the giveaway on the brand's official entry page.",
          touchpoint: packaged[0], destination, destinationUrl: entry?.url ?? destination.url }];
      }
    }

    if (finding.category !== "initiative") return [];
    for (const source of sources) {
      const page = pages.find(item => item.url === source.url);
      if (!page) continue;
      const enroll = page.links?.find(link => official(link.url) && registration.test(link.context) && !closed.test(link.context)
        && (recurrence.test(link.context) || recurrence.test(source.passage)));
      if (!enroll) continue;
      const position = page.text.indexOf(source.passage);
      const nearby = page.text.slice(Math.max(0, position - 1700), position + 2400);
      const surface = nearby.match(physicalProgram)?.[0];
      const touchpoint = surface && quote(page, surface);
      const destination = quote(page, enroll.context);
      if (!touchpoint || !destination) continue;
      const audience = /\b(?:child|children|kids|parents|families)\b/i.test(touchpoint.passage + " " + destination.passage);
      const name = page.headline.split(/[:|]/u)[0].trim().slice(0, 90);
      return [{ finding, placement: audience ? "Proposed sign for parents and caregivers at the in-person program entrance"
        : "Proposed sign at the in-person program entrance",
      action: name ? `Scan to register for ${name} via the published link.` : "Scan to open the program's published registration page.",
      touchpoint, destination, destinationUrl: enroll.url }];
    }
    return [];
  });
}
