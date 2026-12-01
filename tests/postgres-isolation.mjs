import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
import assert from "node:assert/strict";

const db = new PGlite();
await db.exec(`
  create role anon;
  create role authenticated;
  create role service_role;
  create schema auth;
  create table auth.users(id uuid primary key);
  create function auth.uid() returns uuid language sql stable as
    $$ select nullif(current_setting('request.jwt.claim.sub', true),'')::uuid $$;
  grant usage on schema auth to authenticated;
`);
const migrations = new URL("../supabase/migrations/", import.meta.url);
const legacy = "dd000000-0000-4000-8000-000000000004";
let legacyRun;
for (const name of readdirSync(migrations).filter(name => name.endsWith(".sql")).sort()) {
  if (name.endsWith("_private_workspaces.sql")) {
    await db.query("insert into auth.users values ($1)", [legacy]);
    const created = await db.query(`insert into public.flowcode_research_runs(owner_id, request_key, input, effort, status)
      values ($1, gen_random_uuid(), 'Legacy run', 'quick', 'complete') returning id`, [legacy]);
    legacyRun = created.rows[0].id;
  }
  await db.exec(readFileSync(new URL(name, migrations), "utf8"));
}
const a = "aa000000-0000-4000-8000-000000000001";
const b = "bb000000-0000-4000-8000-000000000002";
const key = "cc000000-0000-4000-8000-000000000003";
await db.query("insert into auth.users values ($1),($2)", [a,b]);
const actor = async id => {
  await db.exec("reset role; set role authenticated");
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [id]);
};
const enqueue = (company = "Example") => db.query("select public.flowcode_enqueue($1,$2,'quick') as id",[key,company]);
await actor(legacy);
assert.ok(legacyRun);
const legacyWorkspace = (await db.query("select id from public.flowcode_workspaces")).rows[0].id;
assert.equal((await db.query("select workspace_id from public.flowcode_research_runs where id=$1", [legacyRun])).rows[0].workspace_id, legacyWorkspace);
await actor(a);
const run = (await enqueue()).rows[0].id;
const aWorkspaces = (await db.query("select id,owner_id from public.flowcode_workspaces")).rows;
assert.equal(aWorkspaces.length, 1);
assert.equal(aWorkspaces[0].owner_id, a);
assert.equal((await db.query("select workspace_id from public.flowcode_research_runs where id=$1", [run])).rows[0].workspace_id, aWorkspaces[0].id);
assert.equal((await db.query("select id from public.flowcode_research_runs where id=$1", [legacyRun])).rows.length, 0);
await assert.rejects(db.query("update public.flowcode_workspaces set owner_id=$1", [b]), error => error.code === "42501");
await assert.rejects(db.query(`insert into public.flowcode_research_runs(workspace_id, owner_id, request_key, input, effort)
  values ($1,$2,gen_random_uuid(),'Unauthorized','quick')`, [aWorkspaces[0].id, a]), error => error.code === "42501");
assert.equal((await enqueue()).rows[0].id, run);
await assert.rejects(enqueue("Different"), error => error.code === "23505");
await assert.rejects(db.query("select * from public.flowcode_claim()"), error => error.code === "42501");
await actor(b);
const other = (await enqueue()).rows[0].id;
assert.notEqual(other, run);
const bWorkspaces = (await db.query("select id,owner_id from public.flowcode_workspaces")).rows;
assert.equal(bWorkspaces.length, 1);
assert.equal(bWorkspaces[0].owner_id, b);
assert.notEqual(bWorkspaces[0].id, aWorkspaces[0].id);
await db.exec("reset role");
await assert.rejects(db.query("update public.flowcode_research_runs set workspace_id=$1 where id=$2", [bWorkspaces[0].id, run]), error => error.code === "23503");
await db.exec("reset role; set role service_role");
const first = (await db.query("select * from public.flowcode_claim()")).rows[0];
assert.equal(first.id, run);
assert.equal(first.attempt, 1);
const data = { decision: "hold" };
const source = {id:"sample",url:"https://example.com/program",publisher:"Example",passage:"Official sample passage",retrievedAt:"2026-11-22T10:00:00Z",sha256:"a".repeat(64)};
const finish = (attempt, sources) => db.query("select public.flowcode_finish($1,$2,$3,$4) as ok", [run, attempt, JSON.stringify(data), JSON.stringify(sources)]);
assert.equal((await finish(0,[source])).rows[0].ok,false);
await assert.rejects(finish(1,[{...source,sha256:"invalid"}]));
assert.equal((await finish(1,[source])).rows[0].ok,true);
assert.equal((await finish(1,[source])).rows[0].ok,false);
await actor(a);
await db.query("insert into public.flowcode_research_reviews(run_id,verdict,reason) values ($1,'accept','Reviewed')", [run]);
for (const [table, column] of [["flowcode_research_runs", "id"], ["flowcode_research_evidence", "run_id"], ["flowcode_research_reviews", "run_id"], ["flowcode_run_events", "run_id"]]) {
  assert.ok((await db.query(`select * from public.${table} where ${column}=$1`, [run])).rows.length > 0);
}
await actor(b);
for (const [table, column] of [["flowcode_research_runs", "id"], ["flowcode_research_evidence", "run_id"], ["flowcode_research_reviews", "run_id"], ["flowcode_run_events", "run_id"]]) {
  assert.equal((await db.query(`select * from public.${table} where ${column}=$1`, [run])).rows.length, 0);
}
await assert.rejects(db.query("insert into public.flowcode_research_reviews(run_id,verdict,reason) values ($1,'accept','Foreign')", [run]), error => error.code === "42501");
await db.exec("reset role; set role service_role");
const originalLease = (await db.query("select * from public.flowcode_claim()")).rows[0];
assert.equal(originalLease.id, other);
await db.exec("reset role");
await db.query("update public.flowcode_research_runs set lease_until = now() - interval '1 second' where id = $1", [other]);
await db.exec("set role service_role");
const newLease = (await db.query("select * from public.flowcode_claim()")).rows[0];
assert.equal(newLease.id, other);
assert.equal(newLease.attempt, originalLease.attempt + 1);
assert.equal((await db.query("select public.flowcode_progress($1,$2,'save') as ok", [other, originalLease.attempt])).rows[0].ok, false);
assert.equal((await db.query("select public.flowcode_progress($1,$2,'save') as ok", [other, newLease.attempt])).rows[0].ok, true);
const auditEvent = JSON.stringify([{ seq: 1, event: "model.request", at: new Date().toISOString(), detail: { query: "test" } }]);
const appendAudit = attempt => db.query("select public.flowcode_append_audit($1,$2,$3::jsonb) as ok", [other, attempt, auditEvent]);
assert.equal((await appendAudit(originalLease.attempt)).rows[0].ok, false);
assert.equal((await appendAudit(newLease.attempt)).rows[0].ok, true);
assert.equal((await appendAudit(newLease.attempt)).rows[0].ok, true);
await db.exec("reset role");
assert.equal((await db.query("select count(*)::integer as n from flowcode_private.research_audit where run_id=$1", [other])).rows[0].n, 1);
await actor(a);
await assert.rejects(appendAudit(newLease.attempt), error => error.code === "42501");
await assert.rejects(db.query("select * from flowcode_private.research_audit"), error => error.code === "42501");
await db.exec("reset role; set role anon");
await assert.rejects(db.query("select * from public.flowcode_research_runs"), error => error.code === "42501");
await assert.rejects(db.query("select * from public.flowcode_workspaces"), error => error.code === "42501");
console.log("PASS: workspace backfill, distinct tenants, cross-tenant FK and RLS, anonymous access denial, private worker RPCs, idempotency, fenced atomic completion.");
await actor(a);
for (let count = 1; count < 60; count++) {
  await db.query("select public.flowcode_enqueue(gen_random_uuid(), 'Quota test', 'quick')");
}
const freshSubmission = () => db.query("select public.flowcode_enqueue(gen_random_uuid(), 'Quota test', 'quick')");
await assert.rejects(freshSubmission(), error => error.code === "P0001");
assert.equal((await enqueue()).rows[0].id, run);
await db.exec("reset role");
await db.query("insert into flowcode_private.workspace_limits values ($1, 61)", [aWorkspaces[0].id]);
await actor(a);
await freshSubmission();
await assert.rejects(freshSubmission(), error => error.code === "P0001");
console.log("PASS: rolling workspace limit accepts 60, allows replay at capacity, and honors an administrator override.");
await db.exec("reset role");
const billingEvents = [
  [1,1,"search.request",{call:1,provider:"exa"}],
  [1,2,"search.results",{call:1,urls:["https://example.com"]}],
  [2,1,"model.request",{call:1}],
  [2,2,"model.response",{call:1,detail:{model:"claude-haiku-5-5",usage:{input_tokens:1000,output_tokens:100}}}],
  [2,3,"model.failed",{call:1}],
  [2,4,"search.request",{call:1,provider:"perplexity"}],
  [2,5,"search.failed",{call:1}]
];
for (const [attempt,seq,event,detail] of billingEvents) {
  await db.query("insert into flowcode_private.research_audit values ($1,$2,$3,$4,now(),$5) on conflict do nothing",
    [run,attempt,1000+seq,event,JSON.stringify(detail)]);
}
const trace = id => db.query("select public.flowcode_usage_dashboard(7,$1) as data",[id]);
await actor(a);
const calls = (await trace(run)).rows[0].data.calls;
assert.equal(calls.find(c=>c.provider==="Exa search").estimated_usd,0.007);
const ai=calls.find(c=>c.provider==="Claude");
assert.equal(ai.estimated_usd,0.00015);
assert.equal(ai.outcome,"failed");
assert.equal(calls.find(c=>c.provider==="Perplexity").estimated_usd,null);
assert.equal((await trace(other)).rows[0].data,null);
const report=(await trace(null)).rows[0].data;
assert.ok(report.overview.runs>report.runs.length);
assert.ok(report.runs.every(r=>r.id!==other));
await db.exec("reset role; set role anon");
await assert.rejects(trace(run), error=>error.code==="42501");
console.log("PASS: provider pricing, failed calls after a billed response, attempt isolation, private traces and anonymous denial.");
await db.close();
