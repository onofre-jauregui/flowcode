import { after } from "next/server";
import { processNextRun } from "../../../lib/runs/worker";
import { z } from "zod";
import { readRequestJson } from "../../../lib/runs/request-body";
import { configured, runFields, sameOrigin, userDatabase } from "../../../lib/runs/database";

export const maxDuration = 240;

const inputSchema = z.object({ company: z.string().trim().min(2).max(200), effort: z.enum(["quick", "deep"]), requestKey: z.uuid() }).strict();

async function getSession() {
  if (!configured()) return null;
  const database = await userDatabase();
  const { data: { user } } = await database.auth.getUser();
  return user ? database : null;
}

export async function GET() {
  const database = await getSession();
  if (!database) return Response.json({ error: "Sign in required." }, { status: 401 });
  const result = await database.from("flowcode_research_runs").select(runFields).order("created_at", { ascending: false }).limit(40);
  if (result.error) return Response.json({ error: "Unable to list investigations." }, { status: 500 });
  return Response.json(result.data, { headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(request: Request) {
  if (!sameOrigin(request)) return Response.json({ error: "Origin rejected." }, { status: 403 });
  const input = inputSchema.safeParse(await readRequestJson(request));
  if (!input.success) return Response.json({ error: "Enter a company name or website and research depth." }, { status: 400 });
  const database = await getSession();
  if (!database) return Response.json({ error: "Sign in required." }, { status: 401 });
  const { requestKey, company, effort } = input.data;
  const created = await database.rpc("flowcode_enqueue", { p_key: requestKey, p_input: company, p_effort: effort });
  if (created.error?.code === "23505") return Response.json({ error: "That request key is already in use for another investigation." }, { status: 409 });
  if (created.error?.code === "P0001") return Response.json({ error: "Hourly investigation limit reached." }, { status: 429 });
  if (created.error) return Response.json({ error: "Unable to queue the investigation." }, { status: 500 });
  if (process.env.FLOWCODE_HOSTED_WORKER === "enabled") after(async () => { await processNextRun(); });
  const run = await database.from("flowcode_research_runs").select(runFields).eq("id", created.data).single();
  if (run.error) return Response.json({ error: "Unable to read the queued investigation." }, { status: 500 });
  return Response.json(run.data, { status: 202, headers: { "Cache-Control": "private, no-store" } });
}
