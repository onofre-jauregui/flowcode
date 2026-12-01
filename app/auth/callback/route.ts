import { appOrigin } from "../../../lib/runs/config";
import { configured, userDatabase } from "../../../lib/runs/database";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const origin = appOrigin() ?? url.origin;
  const code = url.searchParams.get("code");
  const flowId = url.searchParams.get("sb_flow_id");
  if (code && configured()) {
    const database = await userDatabase();
    const { data, error } = await database.auth.exchangeCodeForSession(code, flowId ? { flowId } : undefined);
    if (!error && data.session) return Response.redirect(new URL("/investigations", origin), 303);
  }
  return Response.redirect(new URL("/investigations?signin=failed", origin), 303);
}
