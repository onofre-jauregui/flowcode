import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { appOrigin, publicDatabaseConfig } from "./lib/runs/config";

export async function proxy(request: NextRequest) {
  const settings = publicDatabaseConfig();
  const origin = appOrigin();
  let response = NextResponse.next({ request });
  if (!settings || !origin) return response;

  const database = createServerClient(settings.url, settings.key, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll: (updates, headers) => {
        for (const { name, value } of updates) request.cookies.set(name, value);
        const next = NextResponse.next({ request });
        for (const cookie of response.cookies.getAll()) next.cookies.set(cookie);
        for (const { name, value, options } of updates) {
          next.cookies.set(name, value, { ...options, sameSite: "lax", httpOnly: true, secure: origin.startsWith("https:") });
        }
        for (const [name, value] of Object.entries(headers)) next.headers.set(name, value);
        response = next;
      },
    },
  });
  await database.auth.getClaims();
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

export const config = { matcher: ["/investigations", "/history", "/settings/:path*"] };
