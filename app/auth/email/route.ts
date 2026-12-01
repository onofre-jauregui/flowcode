import { z } from "zod";
import { configured, sameOrigin, userDatabase } from "../../../lib/runs/database";
import { readRequestJson } from "../../../lib/runs/request-body";
import { appOrigin } from "../../../lib/runs/config";

const email = z.email().max(254);
const body = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("send"), email }),
  z.strictObject({ action: z.literal("verify"), email, code: z.string().regex(/^\d{6}$/) }),
]);

function failure(error: string, status: number) {
  return Response.json({ error }, { status });
}

export async function POST(request: Request) {
  if (!sameOrigin(request)) return failure("Origin rejected.", 403);
  const input = body.safeParse(await readRequestJson(request));
  if (!input.success) return failure("Enter a valid email address and, when requested, a six-digit code.", 400);
  if (!configured()) return failure("Sign-in is temporarily unavailable.", 503);

  try {
    const database = await userDatabase();
    const address = input.data.email.toLowerCase();
    if (input.data.action === "send") {
      const redirectTo = new URL("/auth/callback", appOrigin() ?? request.url).href;
      const { error } = await database.auth.signInWithOtp({
        email: address, options: { shouldCreateUser: true, emailRedirectTo: redirectTo },
      });
      if (error?.status === 429) return failure("Wait a minute before requesting another code.", 429);
      if (error) return failure("A code could not be sent. Try again later or continue with Google.", 502);
      return new Response(null, { status: 204 });
    }

    const { data, error } = await database.auth.verifyOtp({ email: address, token: input.data.code, type: "email" });
    if (error?.status === 429) return failure("Too many attempts. Wait a minute and try again.", 429);
    if (error || !data.session) return failure("That code could not be verified. Check it or request a new one.", 401);
    return new Response(null, { status: 204 });
  } catch {
    return failure("Sign-in is temporarily unavailable. Try again later.", 503);
  }
}
