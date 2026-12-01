import { after } from "next/server";
import { processNextRun } from "../../../../lib/runs/worker";
import { z } from "zod";
import { readRequestJson } from "../../../../lib/runs/request-body";
import { configured, runFields, sameOrigin, userDatabase } from "../../../../lib/runs/database";

export const maxDuration = 240;

const reviewSchema = z.object({ verdict: z.enum(["accept", "change", "reject"]), reason: z.string().trim().max(1000) }).strict();

async function ownRun(context: RouteContext<"/api/runs/[id]">) {
  const { id } = await context.params;
  if (!z.uuid().safeParse(id).success) return { response: Response.json({ error: "Investigation not found." }, { status: 404 }) };
  if (!configured()) return { response: Response.json({ error: "Sign in required." }, { status: 401 }) };
  const database = await userDatabase();
  const { data: { user } } = await database.auth.getUser();
  if (!user) return { response: Response.json({ error: "Sign in required." }, { status: 401 }) };
  const { data, error } = await database.from("flowcode_research_runs").select(runFields).eq("id", id).maybeSingle();
  if (error) return { response: Response.json({ error: "Unable to read the investigation." }, { status: 500 }) };
  if (!data) return { response: Response.json({ error: "Investigation not found." }, { status: 404 }) };
  return { database, data };
}

export async function GET(_request: Request, context: RouteContext<"/api/runs/[id]">) {
  const run = await ownRun(context);
  if (run.data?.status === "queued" && process.env.FLOWCODE_HOSTED_WORKER === "enabled") {
    after(async () => { await processNextRun(); });
  }
  return run.response ?? Response.json(run.data, { headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(request: Request, context: RouteContext<"/api/runs/[id]">) {
  if (!sameOrigin(request)) return Response.json({ error: "Origin rejected." }, { status: 403 });
  const review = reviewSchema.safeParse(await readRequestJson(request));
  if (!review.success) return Response.json({ error: "Invalid review." }, { status: 400 });
  const run = await ownRun(context);
  if (run.response) return run.response;
  if (run.data.status !== "complete") return Response.json({ error: "Wait until the investigation finishes." }, { status: 409 });
  const saved = await run.database.from("flowcode_research_reviews").insert({ run_id: run.data.id, ...review.data });
  if (saved.error) return Response.json({ error: "Unable to save feedback." }, { status: 500 });
  return Response.json({ saved: true }, { status: 201 });
}
