
create or replace function private.has_analytics_permission(
  p_restaurant_id uuid,
  p_permission text
) returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.restaurant_members rm
    where rm.restaurant_id = p_restaurant_id
      and rm.user_id = (select auth.uid())
      and rm.status = 'active'
      and (
        rm.roles @> array['owner']::text[]
        or (
          p_permission <> 'analytics.permissions.manage'
          and exists (
            select 1
            from public.restaurant_user_permissions up
            where up.restaurant_id = p_restaurant_id
              and up.user_id = (select auth.uid())
              and p_permission = any(up.permissions)
          )
        )
      )
  );
$$;

create or replace function public.atlas_analytics_log_export(
  p_restaurant_id uuid,
  p_report_id text,
  p_period_start timestamptz,
  p_period_end timestamptz
) returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare v_permission text;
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
    else null
  end;
  if v_permission is null
     or not private.has_analytics_permission(p_restaurant_id,'analytics.access')
     or not private.has_analytics_permission(p_restaurant_id,v_permission)
     or not private.has_analytics_permission(p_restaurant_id,'analytics.export') then
    raise exception 'Export non autorisé.' using errcode = '42501';
  end if;
  if p_period_start is null or p_period_end is null or p_period_end <= p_period_start
     or p_period_end - p_period_start > interval '731 days' then
    raise exception 'Période invalide.' using errcode = '22023';
  end if;
  insert into public.restaurant_analytics_audit
    (restaurant_id,user_id,event_type,report_id,period_start,period_end)
  values (p_restaurant_id,(select auth.uid()),'report_export',p_report_id,p_period_start,p_period_end);
  return true;
end;
$$;

revoke all on function public.atlas_analytics_log_export(uuid,text,timestamptz,timestamptz) from public, anon;
grant execute on function public.atlas_analytics_log_export(uuid,text,timestamptz,timestamptz) to authenticated;
