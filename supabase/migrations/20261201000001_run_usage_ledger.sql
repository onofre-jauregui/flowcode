-- Persist one priced or explicitly unpriced record per provider call and worker attempt.
create table flowcode_private.usage_calls (
 run_id uuid not null references public.flowcode_research_runs(id) on delete cascade,
 attempt integer not null, kind text not null, call_no integer not null,
 provider text not null, started_at timestamptz not null, ended_at timestamptz,
 outcome text not null default 'started', estimated_usd numeric,
 units jsonb, price_basis text, primary key(run_id,attempt,kind,call_no)
);
alter table flowcode_private.usage_calls enable row level security;
revoke all on flowcode_private.usage_calls from public, anon, authenticated, service_role;

create function flowcode_private.record_usage(a flowcode_private.research_audit)
returns void language plpgsql set search_path='' as $$
declare
 k text; n integer; p text; d jsonb := a.detail; u jsonb; amount numeric; basis text;
 rate numeric; input_count numeric; output_count numeric; billed_units jsonb;
begin
 if a.event not in ('model.request','model.response','model.failed','search.request','search.results','search.failed',
   'pages.recovery.request','pages.recovery.result','pages.recovery.failed') then return; end if;
 k := split_part(a.event,'.',1);
 if k='pages' then
   -- Recovery calls within a worker attempt execute sequentially.
   if a.event='pages.recovery.request' then n:=a.seq;
   else select max(call_no) into n from flowcode_private.usage_calls where run_id=a.run_id and attempt=a.attempt and kind=k; end if;
 else n:=(d->>'call')::integer; end if;
 if n is null then return; end if;
 if a.event like '%.request' then
   p:=case k when 'model' then 'Claude' when 'pages' then 'Exa contents'
     else case d->>'provider' when 'exa' then 'Exa search' when 'perplexity' then 'Perplexity' else 'Unknown' end end;
   insert into flowcode_private.usage_calls(run_id,attempt,kind,call_no,provider,started_at)
   values(a.run_id,a.attempt,k,n,p,a.recorded_at) on conflict do nothing;
   return;
 end if;
 select provider into p from flowcode_private.usage_calls where run_id=a.run_id and attempt=a.attempt and kind=k and call_no=n;
 if a.event like '%.failed' then
   update flowcode_private.usage_calls set outcome='failed',ended_at=a.recorded_at
   where run_id=a.run_id and attempt=a.attempt and kind=k and call_no=n;
   return; -- A response rejected by schema validation still incurred its stored charge.
 end if;
 if p in ('Exa contents','Exa search') and jsonb_typeof(d->'reportedUsd')='number' then
   amount:=(d->>'reportedUsd')::numeric; basis:='Exa response: costDollars.total';
 elsif p='Claude' then
   u:=d#>'{detail,usage}'; input_count:=(u->>'input_tokens')::numeric; output_count:=(u->>'output_tokens')::numeric;
   billed_units:=jsonb_build_object('model',d#>>'{detail,model}','usage',u);
   if d#>>'{detail,model}' like 'claude-haiku-5-5%' and
      coalesce((u->>'cache_creation_input_tokens')::numeric,0)=0 and coalesce((u->>'cache_read_input_tokens')::numeric,0)=0 and
      coalesce(u->>'service_tier','standard')='standard' then
     rate:=case when input_count>100000 then 0.50 else 0.10 end;
     amount:=(input_count*rate+output_count*rate*5)/1000000;
     basis:='2026-11-30 USD per million tokens: input '||rate||', output '||(rate*5);
   end if;
 elsif p='Exa search' and jsonb_typeof(d->'urls')='array' then
   billed_units:=jsonb_build_object('results',jsonb_array_length(d->'urls'));
   amount:=0.007+0.001*greatest(jsonb_array_length(d->'urls')-10,0);
   basis:='2026-11-30 USD: 0.007 per auto search + 0.001 per returned result above 10';
 elsif p='Perplexity' then
   billed_units:='{"requests":1}'; amount:=0.005; basis:='2026-11-30 USD: 0.005 per successful standard search request';
 end if;
 -- Recovered usable documents do not measure billed pages. Leave unpriced.
 update flowcode_private.usage_calls set ended_at=a.recorded_at,outcome='returned',estimated_usd=amount,units=billed_units,price_basis=basis
 where run_id=a.run_id and attempt=a.attempt and kind=k and call_no=n;
end $$;
revoke all on function flowcode_private.record_usage(flowcode_private.research_audit) from public,anon,authenticated;
create function flowcode_private.track_usage() returns trigger language plpgsql set search_path='' as $$
begin perform flowcode_private.record_usage(new); return new; end $$;
revoke all on function flowcode_private.track_usage() from public,anon,authenticated;
create trigger track_usage after insert on flowcode_private.research_audit for each row execute function flowcode_private.track_usage();
do $$ declare a flowcode_private.research_audit;
begin for a in select * from flowcode_private.research_audit order by run_id,attempt,seq loop
 perform flowcode_private.record_usage(a);
end loop; end $$;

-- Shared totals expose no identities. Only the signed-in owner's runs and call metadata are returned.
create function flowcode_private.usage_dashboard(p_days integer,p_run uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare actor uuid:=auth.uid(); payload jsonb;
begin
 if actor is null then raise exception 'Sign in required' using errcode='42501'; end if;
 if p_days not in (3,7) or p_days is null then raise exception 'Invalid reporting period'; end if;
 if p_run is not null then
   if not exists(select 1 from public.flowcode_research_runs where id=p_run and owner_id=actor) then return null; end if;
   return jsonb_build_object(
     'calls',(select coalesce(jsonb_agg(to_jsonb(c)-'run_id' order by attempt,started_at,kind,call_no),'[]') from flowcode_private.usage_calls c where run_id=p_run),
     'events',(select coalesce(jsonb_agg(jsonb_build_object('attempt',attempt,'stage',stage,'time',occurred_at) order by occurred_at,id),'[]') from public.flowcode_run_events where run_id=p_run));
 end if;
 with runs as materialized (
 select r.id,r.input,r.effort,r.status,r.created_at,r.attempt,r.owner_id,
   extract(epoch from(coalesce(r.completed_at,case when r.status='failed' then
      (select max(occurred_at) from public.flowcode_run_events where run_id=r.id and stage='failed') end)-r.created_at)) as seconds,
   sum(c.estimated_usd) as priced_usd,
   (count(c.run_id)=0 or count(c.run_id)<>count(c.estimated_usd) or count(distinct c.attempt)<r.attempt or r.status not in ('complete','failed')) as partial
 from public.flowcode_research_runs r left join flowcode_private.usage_calls c on c.run_id=r.id
 where r.created_at>=now()-make_interval(days=>p_days) group by r.id)
 select jsonb_build_object('overview', (select jsonb_build_object('runs',count(*),'partial',count(*) filter(where partial),
  'priced_usd',sum(priced_usd),'median',percentile_cont(.5) within group(order by seconds),'p95',percentile_cont(.95) within group(order by seconds)) from runs),
  'runs',(select coalesce(jsonb_agg(to_jsonb(r)-'owner_id' order by created_at desc,id),'[]') from runs r where owner_id=actor))
 into payload;
 return payload;
end $$;
revoke all on function flowcode_private.usage_dashboard(integer,uuid) from public,anon,service_role;
grant execute on function flowcode_private.usage_dashboard(integer,uuid) to authenticated;
create function public.flowcode_usage_dashboard(p_days integer,p_run uuid default null)
returns jsonb language sql stable security invoker set search_path='' as $$
 select flowcode_private.usage_dashboard(p_days,p_run);
$$;
revoke all on function public.flowcode_usage_dashboard(integer,uuid) from public,anon,service_role;
grant execute on function public.flowcode_usage_dashboard(integer,uuid) to authenticated;
