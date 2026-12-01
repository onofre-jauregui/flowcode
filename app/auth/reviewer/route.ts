import { createHash, timingSafeEqual } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { configured, sameOrigin, userDatabase } from "../../../lib/runs/database";
import { appOrigin, publicDatabaseConfig } from "../../../lib/runs/config";

export const maxDuration = 240;
const digest = (value: string) => createHash("sha256").update(value).digest();

export async function POST(request: Request) {
  if (!sameOrigin(request)) return new Response("Origin rejected.", { status: 403 });
  const destination = new URL("/investigations", appOrigin() ?? request.url);
  const fail = () => Response.redirect(new URL("?signin=failed", destination), 303);
  const email = process.env.FLOWCODE_REVIEWER_EMAIL;
  const password = process.env.FLOWCODE_REVIEWER_CODE;
  const expected = process.env.FLOWCODE_REVIEWER_ACCESS_CODE ?? password;
  const code = (await request.formData()).get("code");
  if (!configured() || !email || !password || password.length < 16 || !expected || expected.length < 12 || typeof code !== "string"
      || code.length > 128 || !timingSafeEqual(digest(code), digest(expected))) return fail();
  const database = await userDatabase();
  let login = await database.auth.signInWithPassword({ email, password });
  if (login.error?.code === "invalid_credentials") {
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const config = publicDatabaseConfig();
    if (!config || !key) return fail();
    const admin = createClient(config.url, key, { auth: { persistSession: false, autoRefreshToken: false } });
    await admin.auth.admin.createUser({ email, password, email_confirm: true, app_metadata: { flowcode_reviewer: true } });
    login = await database.auth.signInWithPassword({ email, password });
  }
  if (login.error || !login.data.user?.app_metadata.flowcode_reviewer) {
    if (!login.error) await database.auth.signOut({ scope: "local" });
    return fail();
  }
  return Response.redirect(destination, 303);
}
