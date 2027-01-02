begin;

insert into public.restaurant_analytics_payments(
  restaurant_id,transaction_id,closing_id,paid_at,payment_method,amount_cents,tip_cents,raw_transaction,imported_at
) values (
  '93000000-0000-0000-0000-000000000009','analytics-payment-fixture','cash-cycle-fixture',
  now(),'cash',1200,0,'{}'::jsonb,now()
);

do $$
begin
  if not (select prosecdef from pg_proc where oid='public.atlas_analytics_sync_cash_snapshot(uuid)'::regprocedure) then
    raise exception 'cash snapshot sync must execute as a permission-checked definer';
  end if;
  if not has_function_privilege('authenticated','public.atlas_analytics_sync_cash_snapshot(uuid)','EXECUTE') then
    raise exception 'authenticated users with analytics.cash must be able to invoke the guarded sync';
  end if;
  if has_function_privilege('anon','public.atlas_analytics_sync_cash_snapshot(uuid)','EXECUTE') then
    raise exception 'anonymous users must not execute cash snapshot sync';
  end if;
  if has_table_privilege('authenticated','public.restaurant_analytics_payments','INSERT')
     or has_table_privilege('authenticated','public.restaurant_analytics_payments','UPDATE')
     or has_table_privilege('authenticated','public.restaurant_analytics_payments','DELETE') then
    raise exception 'authenticated users must not write payment snapshot rows directly';
  end if;
  if has_table_privilege('anon','public.restaurant_analytics_payments','SELECT')
     or has_table_privilege('anon','public.restaurant_analytics_payments','INSERT') then
    raise exception 'anonymous users must have no payment snapshot access';
  end if;
  if not has_table_privilege('authenticated','public.restaurant_analytics_payments','SELECT') then
    raise exception 'authenticated analytics reads require SELECT privilege';
  end if;
end $$;

select set_config('request.jwt.claim.test_cash','true',true);
set local role authenticated;
do $$
declare visible_count integer;
begin
  select count(*) into visible_count from public.restaurant_analytics_payments
  where transaction_id='analytics-payment-fixture';
  if visible_count<>1 then raise exception 'cash analytics permission should expose the restaurant payment snapshot'; end if;
end $$;
reset role;

select set_config('request.jwt.claim.test_cash','false',true);
set local role authenticated;
do $$
declare visible_count integer;
begin
  select count(*) into visible_count from public.restaurant_analytics_payments
  where transaction_id='analytics-payment-fixture';
  if visible_count<>0 then raise exception 'users without cash analytics permission must not read payment snapshot rows'; end if;
end $$;
reset role;

rollback;
