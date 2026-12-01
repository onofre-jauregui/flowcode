-- Run as a database administrator with psql -v run_id=<UUID> -f scripts/audit-run.sql.
-- Each attempt has its own sequence. The snapshot of the committed attempt is the saved brief.
select attempt, seq, recorded_at, event,
  case when event in ('model.request','model.response','page.fetched','report.snapshot','primary.gate')
    then jsonb_build_object('bytes',octet_length(detail::text),'call',detail->'call','stage',detail->'stage')
    else detail end as summary
from flowcode_private.research_audit
where run_id=:'run_id'::uuid
order by attempt,seq;

select r.id, a.attempt, a.detail = r.result as matches_saved_report, a.detail as reconstructed_report
from public.flowcode_research_runs r join flowcode_private.research_audit a
  on a.run_id=r.id and a.attempt=r.attempt and a.event='report.snapshot'
where r.id=:'run_id'::uuid and r.status='complete';

-- For a full request, response or page, select detail from flowcode_private.research_audit
-- by run_id, attempt and seq. Requests and responses share their numbered call within an attempt.
