export function publicDatabaseConfig() {
  const url = process.env.FLOWCODE_SUPABASE_URL ?? process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_PUBLISHABLE_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) return null;
  return { url, key };
}

export function appOrigin() {
  const value = process.env.FLOWCODE_APP_ORIGIN;
  if (!value) return null;
  try {
    const url = new URL(value);
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (url.origin !== value || (url.protocol !== "https:" && !(url.protocol === "http:" && loopback))) return null;
    return url.origin;
  } catch {
    return null;
  }
}
