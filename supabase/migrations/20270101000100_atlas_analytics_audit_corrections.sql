-- ATLAS Analytics audit corrections: complete export authorization map.
-- This migration is additive and does not change deployed production until migrations are applied.

create or replace function public.atlas_analytics_log_export(
  p_restaurant_id uuid,
  p_report_id text,
  p_period_start timestamptz,
  p_period_end timestamptz
) returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_permission text;
begin
  if (select auth.uid()) is null then
    raise exception 'Authentification requise.' using errcode = '42501';
  end if;

  v_permission := case p_report_id
    when 'overview' then 'analytics.overview'
    when 'overview_simple' then 'analytics.overview'
    when 'revenue_summary' then 'analytics.cash'
    when 'orders_trend' then 'analytics.sales'
    when 'products' then 'analytics.sales'
    when 'employee_sales' then 'analytics.sales.employee'
    when 'stock_movements' then 'analytics.stock'
    when 'reservations' then 'analytics.reservations'
    when 'cash_report' then 'analytics.cash'
    when 'payments_employee' then 'analytics.cash'
    when 'tax_report' then 'analytics.tax'
    when 'product_sales_summary' then 'analytics.sales'
    when 'product_sales_employee' then 'analytics.sales.employee'
    when 'options_sales_summary' then 'analytics.sales'
    when 'options_sales_employee' then 'analytics.sales.employee'
    when 'production_time' then 'analytics.sales'
    when 'product_cancellations' then 'analytics.sales'
    when 'order_cancellations' then 'analytics.sales'
    when 'discounts_summary' then 'analytics.sales'
    when 'discounts_external' then 'analytics.sales'
    when 'discounts_internal' then 'analytics.sales'
    when 'offers_summary' then 'analytics.sales'
    when 'payment_cancellations' then 'analytics.cash'
    when 'losses' then 'analytics.stock'
    else null
  end;

  if v_permission is null
     or not private.has_analytics_permission(p_restaurant_id, 'analytics.access')
     or not private.has_analytics_permission(p_restaurant_id, v_permission)
     or not private.has_analytics_permission(p_restaurant_id, 'analytics.export') then
    raise exception 'Export non autorisé.' using errcode = '42501';
  end if;

  if p_period_start is null or p_period_end is null or p_period_end <= p_period_start
     or p_period_end - p_period_start > interval '731 days' then
    raise exception 'Période invalide.' using errcode = '22023';
  end if;

  insert into public.restaurant_analytics_audit
    (restaurant_id, user_id, event_type, report_id, period_start, period_end)
  values
    (p_restaurant_id, (select auth.uid()), 'report_export', p_report_id, p_period_start, p_period_end);

  return true;
end;
$$;

revoke all on function public.atlas_analytics_log_export(uuid, text, timestamptz, timestamptz) from public, anon;
grant execute on function public.atlas_analytics_log_export(uuid, text, timestamptz, timestamptz) to authenticated;


-- Exclude voided cash transactions from every cash-report aggregate and detail row.
create or replace function public.atlas_analytics_get_cash_report(
  p_restaurant_id uuid, p_period_start timestamptz, p_period_end timestamptz
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare v_result jsonb;
begin
  if (select auth.uid()) is null
     or not private.has_analytics_permission(p_restaurant_id, 'analytics.cash') then
    raise exception 'Accès aux encaissements refusé.' using errcode = '42501';
  end if;
  if p_period_start is null or p_period_end is null or p_period_end <= p_period_start
     or p_period_end - p_period_start > interval '731 days' then
    raise exception 'Période invalide.' using errcode = '22023';
  end if;

  select jsonb_build_object(
    'payment_count', count(*),
    'gross_collected_cents', coalesce(sum(amount_cents + tip_cents), 0),
    'net_sales_cents', coalesce(sum(amount_cents), 0),
    'tips_cents', coalesce(sum(tip_cents), 0),
    'by_method', coalesce((
      select jsonb_agg(to_jsonb(x) order by x.amount_cents desc)
      from (
        select payment_method, count(*) as payment_count,
          sum(amount_cents) as amount_cents, sum(tip_cents) as tips_cents,
          sum(amount_cents) as net_sales_cents,
          sum(amount_cents + tip_cents) as gross_collected_cents
        from public.restaurant_analytics_payments
        where restaurant_id = p_restaurant_id
          and paid_at >= p_period_start and paid_at < p_period_end
          and nullif(raw_transaction->>'voidedAt', '') is null
        group by payment_method
      ) x
    ), '[]'::jsonb),
    'rows', coalesce((
      select jsonb_agg(to_jsonb(y) order by y.paid_at desc)
      from (
        select transaction_id, paid_at, table_name, payment_method,
          amount_cents, tip_cents, amount_cents as net_sales_cents,
          amount_cents + tip_cents as gross_collected_cents
        from public.restaurant_analytics_payments
        where restaurant_id = p_restaurant_id
          and paid_at >= p_period_start and paid_at < p_period_end
          and nullif(raw_transaction->>'voidedAt', '') is null
        order by paid_at desc limit 500
      ) y
    ), '[]'::jsonb),
    'amount_semantics', 'cash_register_transactions_amount_excludes_explicit_card_tip'
  ) into v_result
  from public.restaurant_analytics_payments
  where restaurant_id = p_restaurant_id
    and paid_at >= p_period_start and paid_at < p_period_end
    and nullif(raw_transaction->>'voidedAt', '') is null;

  return coalesce(v_result, '{}'::jsonb);
end;
$$;
revoke all on function public.atlas_analytics_get_cash_report(uuid, timestamptz, timestamptz) from public, anon;
grant execute on function public.atlas_analytics_get_cash_report(uuid, timestamptz, timestamptz) to authenticated;

-- Cash transaction amountCents already excludes explicit card tips; do not subtract tips again.
create or replace function public.atlas_analytics_get_payments_by_employee(
  p_restaurant_id uuid,
  p_period_start timestamptz,
  p_period_end timestamptz,
  p_limit integer default 100
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_result jsonb;
  v_limit integer := greatest(1, least(coalesce(p_limit, 100), 500));
begin
  if auth.uid() is null
     or not private.has_analytics_permission(p_restaurant_id, 'analytics.access')
     or not private.has_analytics_permission(p_restaurant_id, 'analytics.cash') then
    raise exception 'Accès aux encaissements refusé.' using errcode = '42501';
  end if;
  if p_period_start is null or p_period_end is null or p_period_end <= p_period_start
     or p_period_end - p_period_start > interval '731 days' then
    raise exception 'Période invalide.' using errcode = '22023';
  end if;

  with tx as (
    select distinct on (coalesce(t->>'id', md5(t::text)))
      coalesce(nullif(t->>'employeeName', ''), 'Équipe') as employee_name,
      coalesce(nullif(t->>'methodLabel', ''), nullif(t->>'method', ''), 'Autre') as payment_method,
      coalesce(nullif(t->>'amountCents', '')::bigint, 0) as amount_cents,
      coalesce(nullif(t->>'tipCents', '')::bigint, 0) as tip_cents,
      coalesce(nullif(t->>'createdAt', '')::timestamptz, now()) as paid_at
    from public.restaurant_app_state s
    cross join lateral jsonb_each(
      case when jsonb_typeof(s.payload->'employeePadSessionsByEmployee') = 'object'
        then s.payload->'employeePadSessionsByEmployee' else '{}'::jsonb end
    ) e
    cross join lateral (
      select value as session
      from jsonb_array_elements(
        case when jsonb_typeof(e.value->'activeTables') = 'array'
          then e.value->'activeTables' else '[]'::jsonb end
      )
      union all
      select value
      from jsonb_array_elements(
        case when jsonb_typeof(e.value->'completedOrders') = 'array'
          then e.value->'completedOrders' else '[]'::jsonb end
      )
    ) sessions
    cross join lateral jsonb_array_elements(
      case when jsonb_typeof(sessions.session->'paymentData'->'transactions') = 'array'
        then sessions.session->'paymentData'->'transactions' else '[]'::jsonb end
    ) t
    where s.restaurant_id = p_restaurant_id
      and nullif(t->>'voidedAt', '') is null
      and coalesce(nullif(t->>'createdAt', '')::timestamptz, now()) >= p_period_start
      and coalesce(nullif(t->>'createdAt', '')::timestamptz, now()) < p_period_end
    order by coalesce(t->>'id', md5(t::text)),
      coalesce(nullif(t->>'createdAt', '')::timestamptz, now()) desc
  )
  select jsonb_build_object(
    'report_id', 'payments_employee',
    'rows', coalesce(jsonb_agg(to_jsonb(x) order by x.amount_cents desc), '[]'::jsonb)
  )
  into v_result
  from (
    select employee_name, payment_method, count(*) as payment_count,
      sum(amount_cents) as amount_cents,
      sum(tip_cents) as tip_cents,
      sum(amount_cents) as net_sales_cents
    from tx
    group by employee_name, payment_method
    order by sum(amount_cents) desc
    limit v_limit
  ) x;

  insert into public.restaurant_analytics_audit
    (restaurant_id, user_id, event_type, report_id, period_start, period_end)
  values (p_restaurant_id, auth.uid(), 'report_view', 'payments_employee', p_period_start, p_period_end);

  return coalesce(v_result, '{}'::jsonb);
end;
$$;
revoke all on function public.atlas_analytics_get_payments_by_employee(uuid, timestamptz, timestamptz, integer) from public, anon;
grant execute on function public.atlas_analytics_get_payments_by_employee(uuid, timestamptz, timestamptz, integer) to authenticated;
