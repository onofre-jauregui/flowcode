import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { appOrigin, publicDatabaseConfig } from "./config";

export function configured() {
  return Boolean(publicDatabaseConfig() && appOrigin());
}

export async function userDatabase() {
  const settings = publicDatabaseConfig();
  const origin = appOrigin();
  if (!settings || !origin) throw new Error("Live workspace configuration is incomplete.");
  const jar = await cookies();
  return createServerClient(settings.url, settings.key, {
    cookies: {
      getAll: () => jar.getAll(),
      setAll: updates => {
        try {
          for (const { name, value, options } of updates) jar.set(name, value, { ...options, sameSite: "lax", httpOnly: true, secure: origin.startsWith("https:") });
        } catch {
          // Server components cannot write cookies. API handlers can refresh the session.
        }
      },
    },
  });
}

export function sameOrigin(request: Request) {
  const expected = appOrigin() ?? new URL(request.url).origin;
  return request.headers.get("origin") === expected;
}

export const runFields = "id,input,effort,created_at,status,stage,result";
