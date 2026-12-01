import { appOrigin } from "../../../lib/runs/config";
import { configured, sameOrigin, userDatabase } from "../../../lib/runs/database";

export async function POST(request: Request) {
  if (!sameOrigin(request)) return new Response("Origin rejected.", { status: 403 });
  const origin = appOrigin() ?? new URL(request.url).origin;
  const signin = new URL("/investigations?signin=failed", origin);
  if (!configured()) return Response.redirect(signin, 303);
  const database = await userDatabase();
  const { data, error } = await database.auth.signInWithOAuth({
    provider: "google",
    options: { redirectTo: new URL("/auth/callback", origin).toString() },
  });
  return Response.redirect(error || !data.url ? signin : data.url, 303);
}
