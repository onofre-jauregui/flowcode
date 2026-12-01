-- Database administrators may override the rolling hourly quota for individual workspaces.
create table flowcode_private.workspace_limits (
  workspace_id uuid primary key references public.flowcode_workspaces(id) on delete cascade,
  submissions_per_hour integer not null check (submissions_per_hour > 0)
);
revoke all on flowcode_private.workspace_limits from public, anon, authenticated, service_role;
alter table flowcode_private.workspace_limits enable row level security;

create or replace function flowcode_private.flowcode_enqueue(p_key uuid, p_input text, p_effort text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare actor uuid := auth.uid();
declare tenant uuid;
declare existing public.flowcode_research_runs;
begin
  if actor is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  select id into tenant from public.flowcode_workspaces where owner_id = actor;
  if tenant is null then raise exception 'Workspace unavailable' using errcode = '42501'; end if;

  perform pg_advisory_xact_lock(hashtextextended(tenant::text, 0));
  select * into existing from public.flowcode_research_runs
    where owner_id = actor and request_key = p_key;
  if found then
    if existing.input is distinct from btrim(p_input) or existing.effort is distinct from p_effort then
      raise exception 'Request key already used for a different investigation' using errcode = '23505';
    end if;
  else
    if (select count(*) from public.flowcode_research_runs
        where workspace_id = tenant and created_at >= now() - interval '1 hour') >= coalesce((select submissions_per_hour from flowcode_private.workspace_limits where workspace_id = tenant), 60) then
      raise exception 'Hourly investigation limit reached' using errcode = 'P0001';
    end if;
    insert into public.flowcode_research_runs(workspace_id, owner_id, request_key, input, effort)
      values (tenant, actor, p_key, btrim(p_input), p_effort) returning * into existing;
  end if;
  return existing.id;
end;
$$;

create or replace function public.flowcode_claim()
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
    attempt = r.attempt + 1, lease_until = now() + interval '5 minutes'
    where r.id = job.id returning r.* into job;
  insert into public.flowcode_run_events(run_id, attempt, stage) values (job.id, job.attempt, 'resolve');
  return query select job.id, job.input, job.effort, job.attempt;
end;
$$;

