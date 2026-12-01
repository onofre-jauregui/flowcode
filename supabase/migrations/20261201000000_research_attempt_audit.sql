create table flowcode_private.research_audit (
  run_id uuid not null references public.flowcode_research_runs(id) on delete cascade,
  attempt integer not null,
  seq integer not null,
  event text not null,
  recorded_at timestamptz not null,
  detail jsonb not null,
  primary key (run_id, attempt, seq)
);
alter table flowcode_private.research_audit enable row level security;
revoke all on flowcode_private.research_audit from public, anon, authenticated, service_role;

create function public.flowcode_append_audit(p_run uuid, p_attempt integer, p_events jsonb)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  perform 1 from public.flowcode_research_runs
    where id=p_run and attempt=p_attempt and status='running' and lease_until>now() for share;
  if not found then return false; end if;
  insert into flowcode_private.research_audit(run_id,attempt,seq,event,recorded_at,detail)
    select p_run,p_attempt,e.seq,e.event,e.at,e.detail from jsonb_to_recordset(p_events)
      as e(seq integer,event text,at timestamptz,detail jsonb)
    on conflict (run_id,attempt,seq) do nothing;
  return true;
end;
$$;
revoke all on function public.flowcode_append_audit(uuid,integer,jsonb) from public, anon, authenticated;
grant execute on function public.flowcode_append_audit(uuid,integer,jsonb) to service_role;
