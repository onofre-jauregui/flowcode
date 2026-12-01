import { appOrigin } from "../../../lib/runs/config";
import { configured, sameOrigin, userDatabase } from "../../../lib/runs/database";

export async function POST(request: Request) {
  if (!sameOrigin(request)) return new Response("Origin rejected.", { status: 403 });
  if (configured()) {
    const database = await userDatabase();
    const { error } = await database.auth.signOut();
    if (error) return new Response("Sign-out failed. Please retry.", { status: 502 });
  }
  return Response.redirect(new URL("/investigations", appOrigin() ?? request.url), 303);
}
