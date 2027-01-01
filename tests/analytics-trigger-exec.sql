begin;

do $$
begin
  if has_function_privilege('anon', 'public.atlas_analytics_capture_payment_events()', 'EXECUTE') then
    raise exception 'anon must not execute analytics payment trigger function';
  end if;
  if has_function_privilege('authenticated', 'public.atlas_analytics_capture_payment_events()', 'EXECUTE') then
    raise exception 'authenticated must not execute analytics payment trigger function';
  end if;
  if not exists (
    select 1
    from pg_trigger t
    join pg_proc p on p.oid = t.tgfoid
    join pg_class c on c.oid = t.tgrelid
    join pg_namespace n on n.oid = c.relnamespace
    where not t.tgisinternal
      and n.nspname = 'public'
      and c.relname = 'restaurant_app_state'
      and t.tgname = 'restaurant_app_state_analytics_payment_events'
      and p.proname = 'atlas_analytics_capture_payment_events'
      and t.tgenabled <> 'D'
  ) then
    raise exception 'analytics payment capture trigger must remain enabled';
  end if;
end
$$;

rollback;
