import { createClient } from "@supabase/supabase-js";
import { createAuditWriter } from "./audit";
import { investigate } from "../research/collect";
import type { Effort } from "./contracts";

function workerDatabase() {
  const { SUPABASE_SERVICE_ROLE_KEY: key, EXA_API_KEY, PERPLEXITY_API_KEY, ANTHROPIC_API_KEY, ANTHROPIC_MODEL } = process.env;
  const url = process.env.FLOWCODE_SUPABASE_URL ?? process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!url?.trim() || !key?.trim() || !EXA_API_KEY?.trim() || !ANTHROPIC_API_KEY?.trim() || !ANTHROPIC_MODEL?.trim()) {
    throw new Error("Set FLOWCODE_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, EXA_API_KEY, ANTHROPIC_API_KEY, and ANTHROPIC_MODEL for the worker.");
  }
  if (!PERPLEXITY_API_KEY?.trim()) console.warn("Perplexity is not configured. Quick runs are available and Deep runs will have partial search coverage.");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}
const deadline = () => AbortSignal.timeout(8000);
type Job = { id: string; input: string; effort: Effort; attempt: number };

class LeaseLost extends Error {
  constructor() {
    super("The worker no longer holds the run lease.");
    this.name = "LeaseLost";
  }
}

export async function processNextRun() {
  const database = workerDatabase();
  const claimed = await database.rpc("flowcode_claim").abortSignal(deadline());
  if (claimed.error) throw new Error("Could not claim work.");
  const job: Job | undefined = claimed.data?.[0];
  if (!job) return false;
  const lease = { p_run: job.id, p_attempt: job.attempt };
  const audit = createAuditWriter(async events => {
    const saved = await database.rpc("flowcode_append_audit", { ...lease, p_events: events }).abortSignal(deadline());
    if (saved.error) throw new Error("Could not persist the research audit.");
    if (saved.data !== true) throw new LeaseLost();
  });
  const progress = async (stage: string) => {
    const updated = await database.rpc("flowcode_progress", { ...lease, p_stage: stage }).abortSignal(deadline());
    if (updated.error || updated.data !== true) throw new LeaseLost();
  };
  try {
    const brief = await investigate(job.input, job.effort, progress, undefined, audit.record);
    audit.record("report.snapshot", brief);
    await audit.flush();
    await progress("save");
    const saved = await database.rpc("flowcode_finish", { ...lease, p_result: brief, p_sources: brief.evidence }).abortSignal(deadline());
    if (saved.error) throw new Error("Could not commit the brief.");
    if (saved.data !== true) throw new LeaseLost();
    console.info(JSON.stringify({ id: job.id, attempt: job.attempt, decision: brief.decision, durationMs: brief.durationMs }));
  } catch (failure) {
    await audit.flush().catch(() => undefined);
    const retry = await database.rpc("flowcode_retry", lease).abortSignal(deadline());
    console.error(JSON.stringify({ id: job.id, attempt: job.attempt, event: failure instanceof LeaseLost ? "lease_lost" : "worker_error", retryRecorded: !retry.error && retry.data === true }));
  }
  return true;
}
