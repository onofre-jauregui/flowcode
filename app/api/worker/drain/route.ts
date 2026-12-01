import { processNextRun } from "../../../../lib/runs/worker";

export const maxDuration = 240;

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== "Bearer " + secret) {
    return new Response(null, { status: 401 });
  }
  return Response.json({ processed: await processNextRun() }, { headers: { "Cache-Control": "no-store" } });
}
