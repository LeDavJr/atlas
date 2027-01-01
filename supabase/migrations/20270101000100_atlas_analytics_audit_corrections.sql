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
    when 'orders_trend' then 'analytics.sales'
    when 'products' then 'analytics.sales'
    when 'employee_sales' then 'analytics.sales.employee'
    when 'stock_movements' then 'analytics.stock'
    when 'reservations' then 'analytics.reservations'
    when 'cash_report' then 'analytics.cash'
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
