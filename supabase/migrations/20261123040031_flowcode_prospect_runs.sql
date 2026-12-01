create table public.flowcode_research_runs (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  request_key uuid not null,
  input text not null check (length(btrim(input)) between 2 and 200),
  effort text not null check (effort in ('quick','deep')),
  created_at timestamptz not null default now(),
  status text not null default 'queued' check (status in ('queued','running','complete','failed')),
  stage text not null default 'queued',
  attempt integer not null default 0,
  lease_until timestamptz,
  available_at timestamptz not null default now(),
  completed_at timestamptz,
  result jsonb,
  unique (owner_id, request_key)
);

create table public.flowcode_research_evidence (
  run_id uuid not null references public.flowcode_research_runs(id) on delete cascade,
  source_id text not null,
  source_url text not null check (source_url ~ '^https://[^[:space:]]+$'),
  passage text not null check (length(passage) between 1 and 4000),
  publisher text not null,
  retrieved_at timestamptz not null,
  content_sha256 text not null check (content_sha256 ~ '^[0-9a-f]{64}$'),
  primary key (run_id, source_id)
);

create table public.flowcode_research_reviews (
  id uuid primary key default gen_random_uuid(),
  run_id uuid not null references public.flowcode_research_runs(id) on delete cascade,
  verdict text not null check (verdict in ('accept','change','reject')),
  reason text not null check (length(reason) <= 1000),
  created_at timestamptz not null default now()
);

create table public.flowcode_run_events (
  id bigint generated always as identity primary key,
  run_id uuid not null references public.flowcode_research_runs(id) on delete cascade,
  attempt integer not null,
  stage text not null,
  occurred_at timestamptz not null default clock_timestamp()
);

create index flowcode_runs_owner_recent on public.flowcode_research_runs(owner_id, created_at desc);
create index flowcode_runs_queue on public.flowcode_research_runs(available_at) where status in ('queued','running');
create index flowcode_reviews_run on public.flowcode_research_reviews(run_id);
create index flowcode_events_run on public.flowcode_run_events(run_id);

alter table public.flowcode_research_runs enable row level security;
alter table public.flowcode_research_evidence enable row level security;
alter table public.flowcode_research_reviews enable row level security;
alter table public.flowcode_run_events enable row level security;

revoke all on public.flowcode_research_runs, public.flowcode_research_evidence,
  public.flowcode_research_reviews, public.flowcode_run_events from public, anon, authenticated, service_role;
grant select on public.flowcode_research_runs, public.flowcode_research_evidence,
  public.flowcode_research_reviews, public.flowcode_run_events to authenticated;
grant insert (run_id, verdict, reason) on public.flowcode_research_reviews to authenticated;

create policy flowcode_read_own_run on public.flowcode_research_runs
  for select to authenticated using (owner_id = (select auth.uid()));
create policy flowcode_read_own_evidence on public.flowcode_research_evidence
  for select to authenticated using (exists (
    select 1 from public.flowcode_research_runs r
    where r.id = flowcode_research_evidence.run_id and r.owner_id = (select auth.uid())
  ));
create policy flowcode_read_own_reviews on public.flowcode_research_reviews
  for select to authenticated using (exists (
    select 1 from public.flowcode_research_runs r
    where r.id = flowcode_research_reviews.run_id and r.owner_id = (select auth.uid())
  ));
create policy flowcode_add_own_review on public.flowcode_research_reviews
  for insert to authenticated with check (exists (
    select 1 from public.flowcode_research_runs r where r.id = flowcode_research_reviews.run_id and r.owner_id = (select auth.uid()) and r.status = 'complete'
  ));
create policy flowcode_read_own_events on public.flowcode_run_events
  for select to authenticated using (exists (
    select 1 from public.flowcode_research_runs r
    where r.id = flowcode_run_events.run_id and r.owner_id = (select auth.uid())
  ));

create function public.flowcode_enqueue(p_key uuid, p_input text, p_effort text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare actor uuid := auth.uid();
declare existing public.flowcode_research_runs;
begin
  if actor is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  perform pg_advisory_xact_lock(hashtextextended(actor::text, 0));
  select * into existing from public.flowcode_research_runs
    where owner_id = actor and request_key = p_key;
  if found then
    if existing.input is distinct from btrim(p_input) or existing.effort is distinct from p_effort then
      raise exception 'Request key already used for a different investigation' using errcode = '23505';
    end if;
  else
    if (select count(*) from public.flowcode_research_runs
        where owner_id = actor and created_at >= now() - interval '1 hour') >= 10 then
      raise exception 'Hourly investigation limit reached' using errcode = 'P0001';
    end if;
    insert into public.flowcode_research_runs(owner_id, request_key, input, effort)
      values (actor, p_key, btrim(p_input), p_effort) returning * into existing;
  end if;
  return existing.id;
end;
$$;

create function public.flowcode_claim()
returns table (id uuid, input text, effort text, attempt integer)
language plpgsql security definer set search_path = '' as $$
declare job public.flowcode_research_runs;
begin
  update public.flowcode_research_runs r set status = 'failed', stage = 'retry_limit', lease_until = null
    where r.status = 'running' and r.lease_until <= now() and r.attempt >= 3;
  select r.* into job from public.flowcode_research_runs r
    where r.available_at <= now() and (r.status = 'queued' or (r.status = 'running' and r.lease_until <= now()))
    order by r.available_at, r.created_at for update skip locked limit 1;
  if not found then return; end if;
  update public.flowcode_research_runs r set status = 'running', stage = 'resolve',
    attempt = r.attempt + 1, lease_until = now() + interval '3 minutes'
    where r.id = job.id returning r.* into job;
  insert into public.flowcode_run_events(run_id, attempt, stage) values (job.id, job.attempt, 'resolve');
  return query select job.id, job.input, job.effort, job.attempt;
end;
$$;

create function public.flowcode_progress(p_run uuid, p_attempt integer, p_stage text)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  update public.flowcode_research_runs set stage = p_stage
    where id = p_run and status = 'running' and attempt = p_attempt and lease_until > now();
  if not found then return false; end if;
  insert into public.flowcode_run_events(run_id, attempt, stage) values (p_run, p_attempt, p_stage);
  return true;
end;
$$;

create function public.flowcode_finish(p_run uuid, p_attempt integer, p_result jsonb, p_sources jsonb)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  update public.flowcode_research_runs set status = 'complete', stage = 'complete',
    result = p_result, completed_at = now(), lease_until = null
    where id = p_run and status = 'running' and attempt = p_attempt and lease_until > now();
  if not found then return false; end if;
  insert into public.flowcode_research_evidence(run_id, source_id, source_url, passage, publisher, retrieved_at, content_sha256)
    select p_run, s.id, s.url, s.passage, s.publisher, s."retrievedAt", s.sha256
    from jsonb_to_recordset(p_sources) as s(id text, url text, passage text, publisher text, "retrievedAt" timestamptz, sha256 text);
  insert into public.flowcode_run_events(run_id, attempt, stage) values (p_run, p_attempt, 'complete');
  return true;
end;
$$;

create function public.flowcode_retry(p_run uuid, p_attempt integer)
returns boolean language plpgsql security definer set search_path = '' as $$
declare next_state text;
begin
  update public.flowcode_research_runs set status = case when attempt >= 3 then 'failed' else 'queued' end,
    stage = case when attempt >= 3 then 'retry_limit' else 'retry_scheduled' end,
    available_at = now() + make_interval(secs => attempt * 5),
    lease_until = null where id = p_run and status = 'running' and attempt = p_attempt and lease_until > now()
    returning stage into next_state;
  if not found then return false; end if;
  insert into public.flowcode_run_events(run_id, attempt, stage) values (p_run, p_attempt, next_state);
  return true;
end;
$$;

revoke all on function public.flowcode_enqueue(uuid,text,text) from public, anon, authenticated, service_role;
revoke all on function public.flowcode_claim(), public.flowcode_progress(uuid,integer,text),
  public.flowcode_finish(uuid,integer,jsonb,jsonb), public.flowcode_retry(uuid,integer)
  from public, anon, authenticated, service_role;
grant execute on function public.flowcode_enqueue(uuid,text,text) to authenticated;
grant execute on function public.flowcode_claim(), public.flowcode_progress(uuid,integer,text),
  public.flowcode_finish(uuid,integer,jsonb,jsonb), public.flowcode_retry(uuid,integer) to service_role;
