import { z } from "zod";
import { configured, userDatabase } from "../../../lib/runs/database";

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const days = Number(params.get("days") ?? 7);
  const run = params.get("run");
  if (![3, 7].includes(days) || (run !== null && !z.uuid().safeParse(run).success))
    return Response.json({ error: "Invalid usage query." }, { status: 400 });
  if (!configured()) return Response.json({ error: "Workspace unavailable." }, { status: 503 });
  const db = await userDatabase();
  const { data: { user } } = await db.auth.getUser();
  if (!user) return Response.json({ error: "Sign in required." }, { status: 401 });
  const { data, error } = await db.rpc("flowcode_usage_dashboard", { p_days: days, p_run: run });
  return Response.json(error ? { error: "Unable to load usage." } : data, {
    status: error ? 503 : data === null ? 404 : 200, headers: { "Cache-Control": "private, no-store" },
  });
}
