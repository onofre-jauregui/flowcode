import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer as createHttpServer } from "node:http";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const hostname = "127.0.0.1";
const mockAuth = process.argv.includes("--mock-auth");
const authRequests = [];
const auth = createHttpServer(async (request, response) => {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString();
  const url = new URL(request.url, "http://localhost");
  const path = url.pathname;
  authRequests.push({ path, redirectTo: url.searchParams.get("redirect_to"), body: text ? JSON.parse(text) : undefined });
  response.setHeader("Content-Type", "application/json");
  if (path === "/auth/v1/otp") return response.end("{}");
  if (path === "/auth/v1/token" || path === "/auth/v1/verify") {
    const user = { id: "aa000000-0000-4000-8000-000000000001", email: "user@example.com", aud: "authenticated" };
    const payload = Buffer.from(JSON.stringify({ sub: user.id, exp: Math.floor(Date.now() / 1000) + 3600 })).toString("base64url");
    return response.end(JSON.stringify({ access_token: `eyJhbGciOiJIUzI1NiJ9.${payload}.mock`, refresh_token: "mock-refresh", expires_in: 3600, token_type: "bearer", user }));
  }
  response.writeHead(404).end("{}");
});
if (mockAuth) await new Promise(resolve => auth.listen(0, hostname, resolve));
const listener = createServer();
await new Promise((resolve, reject) => {
  listener.once("error", reject);
  listener.listen(0, hostname, resolve);
});
const { port } = listener.address();
await new Promise((resolve, reject) => listener.close(error => error ? reject(error) : resolve()));

const origin = `http://${hostname}:${port}`;
const next = fileURLToPath(new URL("../node_modules/next/dist/bin/next", import.meta.url));
const server = spawn(process.execPath, [next, "start", "-H", hostname, "-p", String(port)], {
  env: {
    ...process.env,
    NEXT_TELEMETRY_DISABLED: "1",
    FLOWCODE_SUPABASE_URL: mockAuth ? `http://${hostname}:${auth.address().port}` : "",
    SUPABASE_URL: "https://wrong-project.example",
    SUPABASE_PUBLISHABLE_KEY: mockAuth ? "mock-publishable-key" : "",
    FLOWCODE_APP_ORIGIN: origin,
  },
  stdio: ["ignore", "pipe", "pipe"],
});
const closed = once(server, "close");
let logs = "";
for (const stream of [server.stdout, server.stderr]) {
  stream.on("data", chunk => { logs = (logs + chunk.toString()).slice(-6000); });
}
const http = (path, options = {}) => fetch(origin + path, {
  redirect: "manual",
  signal: AbortSignal.timeout(5000),
  ...options,
});

async function waitForHome() {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (server.exitCode !== null) throw new Error("Next.js exited before serving requests.");
    const response = await http("/").catch(() => null);
    if (response) return response;
    await delay(100);
  }
  throw new Error("Next.js did not start on time.");
}

try {
  const home = await waitForHome();
  assert.equal(home.status, 307);
  assert.equal(new URL(home.headers.get("location"), origin).pathname, "/investigations");
  const workspace = await http("/investigations");
  assert.equal(workspace.status, 200);
  const html = await workspace.text();
  assert.doesNotMatch(html, /Try an example|Open the demo workspace|Demo simulation/);
  if (mockAuth) {
    assert.match(html, /Continue with Google/);
    assert.match(html, /Open reviewer workspace/);
  } else {
    assert.match(html, /Live sign-in requires Supabase configuration/);
  }

  const list = await http("/api/runs");
  assert.equal(list.status, 401);
  assert.match(list.headers.get("cache-control") ?? "", /no-store/);
  await list.body.cancel();

  const headers = { origin, "content-type": "application/json" };
  const post = (body, overrides = {}) => http("/api/runs", {
    method: "POST", headers: { ...headers, ...overrides }, body,
  });
  const request = JSON.stringify({ company: "Example", effort: "quick", requestKey: "cc000000-0000-4000-8000-000000000003" });
  assert.equal((await post(request)).status, 401);
  assert.equal((await post(request, { origin: "https://another.example" })).status, 403);
  assert.equal((await post(request, { "content-type": "text/plain" })).status, 400);
  assert.equal((await post("[" + " ".repeat(9000) + "]")).status, 400);

  const callback = await http("/auth/callback");
  assert.equal(callback.status, 303);
  assert.equal(new URL(callback.headers.get("location"), origin).pathname, "/investigations");
  assert.match(callback.headers.get("cache-control") ?? "", /no-store/);
  if (mockAuth) {
    const email = (body, from = origin) => http("/auth/email", {
      method: "POST", headers: { ...headers, origin: from }, body: JSON.stringify(body),
    });
    assert.equal((await email({ action: "send", email: "user@example.com" }, "https://another.example")).status, 403);
    assert.equal((await email({ action: "verify", email: "user@example.com", code: "123" })).status, 400);
    assert.equal(authRequests.length, 0);
    const sent = await email({ action: "send", email: "User@example.com" });
    assert.equal(sent.status, 204);
    assert.equal(authRequests[0].path, "/auth/v1/otp");
    assert.equal(authRequests[0].body.email, "user@example.com");
    const verified = await email({ action: "verify", email: "user@example.com", code: "123456" });
    assert.equal(verified.status, 204);
    assert.equal(authRequests[1].body.type, "email");
    assert.match(verified.headers.get("set-cookie") ?? "", /HttpOnly/i);
    assert.match(verified.headers.get("cache-control") ?? "", /no-store/);

    const google = await http("/auth/google", { method: "POST", headers: { origin } });
    assert.equal(google.status, 303);
    const authorize = new URL(google.headers.get("location"));
    assert.equal(authorize.pathname, "/auth/v1/authorize");
    assert.equal(authorize.searchParams.get("provider"), "google");
    const redirectTo = new URL(authorize.searchParams.get("redirect_to"));
    assert.equal(redirectTo.origin + redirectTo.pathname, origin + "/auth/callback");
    assert.ok(authorize.searchParams.get("code_challenge"));
    const cookies = google.headers.getSetCookie();
    const verifier = cookies.find(cookie => cookie.includes("code-verifier="));
    assert.match(verifier ?? "", /HttpOnly/i);
    redirectTo.searchParams.set("code", "mock-code");
    const cookie = cookies.map(value => value.split(";")[0]).join("; ");
    const completed = await http(redirectTo.pathname + redirectTo.search, { headers: { cookie } });
    assert.equal(completed.status, 303);
    assert.equal(completed.headers.get("location"), origin + "/investigations");
    assert.equal(authRequests[2].body.auth_code, "mock-code");
    assert.ok(authRequests[2].body.code_verifier);
    assert.match(completed.headers.get("set-cookie") ?? "", /HttpOnly/i);

    const emailRedirect = new URL(authRequests[0].redirectTo);
    assert.equal(emailRedirect.origin + emailRedirect.pathname, origin + "/auth/callback");
    emailRedirect.searchParams.set("code", "email-link-code");
    const emailCookies = sent.headers.getSetCookie().map(value => value.split(";")[0]).join("; ");
    const magicLink = await http(emailRedirect.pathname + emailRedirect.search, { headers: { cookie: emailCookies } });
    assert.equal(magicLink.headers.get("location"), origin + "/investigations");
    assert.equal(authRequests[3].body.auth_code, "email-link-code");
    assert.ok(authRequests[3].body.code_verifier);
    console.log("PASS: Google PKCE, email code and magic link, session cookies and origin checks with a mock Auth provider.");
  }
  console.log("PASS: homepage routes to real investigations, sign-in fallback, API authorization, origin and body guards, non-cacheable auth callback.");
} catch (error) {
  console.error(logs);
  throw error;
} finally {
  server.kill();
  await closed;
  if (mockAuth) await new Promise(resolve => auth.close(resolve));
}
