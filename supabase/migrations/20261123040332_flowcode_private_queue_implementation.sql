create schema flowcode_private;
revoke all on schema flowcode_private from public, anon, authenticated, service_role;
grant usage on schema flowcode_private to authenticated;

alter function public.flowcode_enqueue(uuid,text,text) set schema flowcode_private;
revoke all on function flowcode_private.flowcode_enqueue(uuid,text,text) from public, anon, authenticated, service_role;
grant execute on function flowcode_private.flowcode_enqueue(uuid,text,text) to authenticated;

create function public.flowcode_enqueue(p_key uuid, p_input text, p_effort text)
returns uuid language sql security invoker set search_path = '' as $$
  select flowcode_private.flowcode_enqueue(p_key, p_input, p_effort);
$$;
revoke all on function public.flowcode_enqueue(uuid,text,text) from public, anon, authenticated, service_role;
grant execute on function public.flowcode_enqueue(uuid,text,text) to authenticated;
