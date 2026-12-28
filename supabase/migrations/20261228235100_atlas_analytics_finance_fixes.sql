-- Fix export authorization mapping and TVA aggregate semantics for the completed Analytics reports.
create or replace function public.atlas_analytics_log_export(
  p_restaurant_id uuid,p_report_id text,p_period_start timestamptz,p_period_end timestamptz
) returns boolean language plpgsql security invoker set search_path = '' as $$
declare v_permission text;
begin
  if (select auth.uid()) is null then raise exception 'Authentification requise.' using errcode='42501'; end if;
  v_permission := case p_report_id
    when 'overview' then 'analytics.overview'
    when 'orders_trend' then 'analytics.sales'
    when 'products' then 'analytics.sales'
    when 'employee_sales' then 'analytics.sales.employee'
    when 'stock_movements' then 'analytics.stock'
    when 'reservations' then 'analytics.reservations'
    when 'cash_report' then 'analytics.cash'
    when 'tax_report' then 'analytics.tax'
    else null end;
  if v_permission is null or not private.has_analytics_permission(p_restaurant_id,'analytics.access')
     or not private.has_analytics_permission(p_restaurant_id,v_permission)
     or not private.has_analytics_permission(p_restaurant_id,'analytics.export') then
    raise exception 'Export non autorisé.' using errcode='42501';
  end if;
  if p_period_start is null or p_period_end is null or p_period_end<=p_period_start
     or p_period_end-p_period_start>interval '731 days' then
    raise exception 'Période invalide.' using errcode='22023';
  end if;
  insert into public.restaurant_analytics_audit(restaurant_id,user_id,event_type,report_id,period_start,period_end)
  values(p_restaurant_id,(select auth.uid()),'report_export',p_report_id,p_period_start,p_period_end);
  return true;
end;
$$;
revoke all on function public.atlas_analytics_log_export(uuid,text,timestamptz,timestamptz) from public,anon;
grant execute on function public.atlas_analytics_log_export(uuid,text,timestamptz,timestamptz) to authenticated;

create or replace function public.atlas_analytics_get_tax_report(
  p_restaurant_id uuid,p_period_start timestamptz,p_period_end timestamptz
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare v_result jsonb;
begin
  if (select auth.uid()) is null or not private.has_analytics_permission(p_restaurant_id,'analytics.tax') then
    raise exception 'Accès à l''analyse TVA refusé.' using errcode='42501';
  end if;
  if p_period_start is null or p_period_end is null or p_period_end<=p_period_start
     or p_period_end-p_period_start>interval '731 days' then
    raise exception 'Période invalide.' using errcode='22023';
  end if;
  with base as (
    select i.vat_rate_snapshot,
      sum(i.quantity*i.unit_price-i.discount_amount_snapshot) as amount_including_tax,
      sum(coalesce(i.vat_amount_snapshot,
        case when i.vat_rate_snapshot is not null then
          (i.quantity*i.unit_price-i.discount_amount_snapshot)*i.vat_rate_snapshot/(100+i.vat_rate_snapshot)
        else null end)) as vat_amount,
      count(*) as line_count
    from public.service_order_items i join public.service_orders so
      on so.id=i.order_id and so.restaurant_id=i.restaurant_id
    where i.restaurant_id=p_restaurant_id and coalesce(so.sent_at,so.created_at)>=p_period_start
      and coalesce(so.sent_at,so.created_at)<p_period_end
      and lower(coalesce(so.status,'')) not in ('cancelled','canceled','annule','annulee','void','deleted')
    group by i.vat_rate_snapshot
  )
  select jsonb_build_object(
    'known_lines',coalesce(sum(line_count) filter(where vat_rate_snapshot is not null),0),
    'unknown_lines',coalesce(sum(line_count) filter(where vat_rate_snapshot is null),0),
    'rows',coalesce(jsonb_agg(jsonb_build_object(
      'vat_rate_snapshot',vat_rate_snapshot,
      'amount_including_tax',amount_including_tax,
      'vat_amount',vat_amount,
      'line_count',line_count
    ) order by vat_rate_snapshot) filter(where vat_rate_snapshot is not null),'[]'::jsonb)
  ) into v_result from base;
  return coalesce(v_result,'{}'::jsonb);
end;
$$;
revoke all on function public.atlas_analytics_get_tax_report(uuid,timestamptz,timestamptz) from public,anon;
grant execute on function public.atlas_analytics_get_tax_report(uuid,timestamptz,timestamptz) to authenticated;
