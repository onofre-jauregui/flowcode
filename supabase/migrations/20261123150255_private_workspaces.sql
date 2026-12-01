create table public.flowcode_workspaces (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null unique references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  unique (id, owner_id)
);

alter table public.flowcode_workspaces enable row level security;
revoke all on public.flowcode_workspaces from public, anon, authenticated, service_role;
grant select on public.flowcode_workspaces to authenticated;
create policy flowcode_read_own_workspace on public.flowcode_workspaces
  for select to authenticated using (owner_id = (select auth.uid()));

create function flowcode_private.provision_workspace()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.flowcode_workspaces (owner_id) values (new.id)
    on conflict (owner_id) do nothing;
  return new;
end;
$$;
revoke all on function flowcode_private.provision_workspace() from public, anon, authenticated, service_role;

create trigger flowcode_provision_workspace after insert on auth.users
  for each row execute function flowcode_private.provision_workspace();

insert into public.flowcode_workspaces (owner_id)
  select id from auth.users on conflict (owner_id) do nothing;

alter table public.flowcode_research_runs add column workspace_id uuid;
update public.flowcode_research_runs as run
  set workspace_id = workspace.id
  from public.flowcode_workspaces as workspace where workspace.owner_id = run.owner_id;
alter table public.flowcode_research_runs
  alter column workspace_id set not null,
  add constraint flowcode_run_workspace_owner foreign key (workspace_id, owner_id)
    references public.flowcode_workspaces(id, owner_id) on delete cascade;
create index flowcode_runs_workspace_recent on public.flowcode_research_runs(workspace_id, created_at desc);

alter policy flowcode_read_own_run on public.flowcode_research_runs
  using (workspace_id in (select id from public.flowcode_workspaces));

-- Child rows inherit the authenticated caller's access to their parent run.
alter policy flowcode_read_own_evidence on public.flowcode_research_evidence
  using (exists (select 1 from public.flowcode_research_runs r where r.id = flowcode_research_evidence.run_id));
alter policy flowcode_read_own_reviews on public.flowcode_research_reviews
  using (exists (select 1 from public.flowcode_research_runs r where r.id = flowcode_research_reviews.run_id));
alter policy flowcode_add_own_review on public.flowcode_research_reviews
  with check (exists (select 1 from public.flowcode_research_runs r
    where r.id = flowcode_research_reviews.run_id and r.status = 'complete'));
alter policy flowcode_read_own_events on public.flowcode_run_events
  using (exists (select 1 from public.flowcode_research_runs r where r.id = flowcode_run_events.run_id));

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
        where workspace_id = tenant and created_at >= now() - interval '1 hour') >= 10 then
      raise exception 'Hourly investigation limit reached' using errcode = 'P0001';
    end if;
    insert into public.flowcode_research_runs(workspace_id, owner_id, request_key, input, effort)
      values (tenant, actor, p_key, btrim(p_input), p_effort) returning * into existing;
  end if;
  return existing.id;
end;
$$;
