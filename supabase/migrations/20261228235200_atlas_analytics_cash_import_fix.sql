-- Correct numeric/date validation for the cash-register JSON snapshot importer.
create or replace function public.atlas_analytics_sync_cash_snapshot(p_restaurant_id uuid)
returns integer language plpgsql security invoker set search_path = '' as $$
declare v_count integer := 0;
begin
  if (select auth.uid()) is null
     or not private.has_analytics_permission(p_restaurant_id,'analytics.cash') then
    raise exception 'Accès caisse Analytics refusé.' using errcode='42501';
  end if;
  with cash as (
    select payload->'cashRegister' as register from public.restaurant_app_state where restaurant_id=p_restaurant_id
  ), closures as (
    select c.value as closing from cash,
      lateral jsonb_array_elements(coalesce(cash.register->'closings','[]'::jsonb)) c(value)
  ), transactions as (
    select closing->>'id' as closing_id,t.value as tx from closures,
      lateral jsonb_array_elements(coalesce(closing->'transactions','[]'::jsonb)) t(value)
    union all
    select coalesce(register->'currentCycle'->>'id','cycle-open') as closing_id,t.value as tx from cash,
      lateral jsonb_array_elements(coalesce(register->'currentCycle'->'transactions','[]'::jsonb)) t(value)
  ), normalized as (
    select nullif(tx->>'id','') as transaction_id,closing_id,
      case when coalesce(tx->>'createdAt','') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
        then (tx->>'createdAt')::timestamptz else now() end as paid_at,
      nullif(tx->>'tableName','') as table_name,
      coalesce(nullif(tx->>'method',''),'unknown') as payment_method,
      case when coalesce(tx->>'amountCents','') ~ '^[0-9]+$' then (tx->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(tx->>'tipCents','') ~ '^[0-9]+$' then (tx->>'tipCents')::bigint else 0 end as tip_cents,
      tx as raw_transaction
    from transactions
  )
  insert into public.restaurant_analytics_payments
    (restaurant_id,transaction_id,closing_id,paid_at,table_name,payment_method,amount_cents,tip_cents,raw_transaction,imported_at)
  select p_restaurant_id,transaction_id,closing_id,paid_at,table_name,payment_method,
    amount_cents,least(tip_cents,amount_cents),raw_transaction,now()
  from normalized where transaction_id is not null and amount_cents>=0
  on conflict (restaurant_id,transaction_id) do update set
    closing_id=excluded.closing_id,paid_at=excluded.paid_at,table_name=excluded.table_name,
    payment_method=excluded.payment_method,amount_cents=excluded.amount_cents,
    tip_cents=excluded.tip_cents,raw_transaction=excluded.raw_transaction,imported_at=now();
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;
revoke all on function public.atlas_analytics_sync_cash_snapshot(uuid) from public,anon;
grant execute on function public.atlas_analytics_sync_cash_snapshot(uuid) to authenticated;
