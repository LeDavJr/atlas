-- Analytics employee sales must read the live cloud payload until normalized order tables are populated.
-- Employee and product IDs in ATLAS payloads are text IDs, not UUIDs.
DROP FUNCTION IF EXISTS public.atlas_analytics_get_filtered_report(uuid,text,timestamptz,timestamptz,integer,uuid,uuid,text);
create or replace function public.atlas_analytics_get_filtered_report(
  p_restaurant_id uuid,p_report_id text,p_period_start timestamptz,p_period_end timestamptz,
  p_limit integer default 50,p_employee_id text default null,p_product_id text default null,p_service text default null
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  v_permission text;
  v_timezone text;
  v_limit integer := greatest(1,least(coalesce(p_limit,50),100));
  v_result jsonb;
begin
  if (select auth.uid()) is null then raise exception 'Authentification requise.' using errcode='42501'; end if;
  if p_restaurant_id is null or p_period_start is null or p_period_end is null or p_period_end<=p_period_start
    or p_period_end-p_period_start>interval '731 days' then raise exception 'Période invalide.' using errcode='22023'; end if;
  v_permission := case p_report_id when 'overview' then 'analytics.overview'
    when 'orders_trend' then 'analytics.sales' when 'products' then 'analytics.sales'
    when 'employee_sales' then 'analytics.sales.employee' when 'stock_movements' then 'analytics.stock'
    when 'reservations' then 'analytics.reservations' else null end;
  if v_permission is null or not private.has_analytics_permission(p_restaurant_id,'analytics.access')
    or not private.has_analytics_permission(p_restaurant_id,v_permission) then
    raise exception 'Accès refusé à ce rapport.' using errcode='42501'; end if;
  if p_service is not null and p_service not in ('midi','soir','autre') then raise exception 'Filtre service invalide.' using errcode='22023'; end if;
  select timezone into v_timezone from public.restaurants where id=p_restaurant_id;
  if v_timezone is null then raise exception 'Restaurant introuvable.' using errcode='22023'; end if;

  if p_report_id='overview' then
    select jsonb_build_object('report_id',p_report_id,'period_start',p_period_start,'period_end',p_period_end,
      'orders_count',count(distinct so.id),'ordered_items_amount',coalesce(sum(i.quantity*i.unit_price),0),
      'items_count',coalesce(sum(i.quantity),0),'employees_count',count(distinct so.server_user_id),
      'currency',(select currency from public.restaurants where id=p_restaurant_id),
      'amount_semantics','ordered_items_not_cash_received')
    into v_result from public.service_orders so left join public.service_order_items i
      on i.order_id=so.id and i.restaurant_id=so.restaurant_id
    where so.restaurant_id=p_restaurant_id and coalesce(so.sent_at,so.created_at)>=p_period_start
      and coalesce(so.sent_at,so.created_at)<p_period_end
      and lower(coalesce(so.status,'')) not in ('cancelled','canceled','annule','annulee','void','deleted')
      and (p_employee_id is null or so.server_user_id::text=p_employee_id)
      and (p_product_id is null or i.product_id::text=p_product_id)
      and (p_service is null or case when extract(hour from (coalesce(so.sent_at,so.created_at) at time zone v_timezone)) between 10 and 14 then 'midi'
        when extract(hour from (coalesce(so.sent_at,so.created_at) at time zone v_timezone)) between 17 and 23 then 'soir' else 'autre' end=p_service);

  elsif p_report_id='orders_trend' then
    select jsonb_build_object('report_id',p_report_id,'period_start',p_period_start,'period_end',p_period_end,
      'rows',coalesce(jsonb_agg(to_jsonb(x) order by x.day),'[]'::jsonb),'amount_semantics','ordered_items_not_cash_received')
    into v_result from (
      select (coalesce(so.sent_at,so.created_at) at time zone v_timezone)::date as day,
        count(distinct so.id) as orders_count,coalesce(sum(i.quantity*i.unit_price),0) as ordered_items_amount
      from public.service_orders so left join public.service_order_items i on i.order_id=so.id and i.restaurant_id=so.restaurant_id
      where so.restaurant_id=p_restaurant_id and coalesce(so.sent_at,so.created_at)>=p_period_start and coalesce(so.sent_at,so.created_at)<p_period_end
        and lower(coalesce(so.status,'')) not in ('cancelled','canceled','annule','annulee','void','deleted')
        and (p_employee_id is null or so.server_user_id::text=p_employee_id) and (p_product_id is null or i.product_id::text=p_product_id)
        and (p_service is null or case when extract(hour from (coalesce(so.sent_at,so.created_at) at time zone v_timezone)) between 10 and 14 then 'midi'
          when extract(hour from (coalesce(so.sent_at,so.created_at) at time zone v_timezone)) between 17 and 23 then 'soir' else 'autre' end=p_service)
      group by 1 order by 1
    ) x;

  elsif p_report_id='products' then
    select jsonb_build_object('report_id',p_report_id,'period_start',p_period_start,'period_end',p_period_end,
      'rows',coalesce(jsonb_agg(to_jsonb(x) order by x.ordered_items_amount desc),'[]'::jsonb),'amount_semantics','ordered_items_not_cash_received')
    into v_result from (
      select i.product_id,coalesce(i.name_snapshot,'Article sans nom') as product_name,
        coalesce(i.category_name_snapshot,'Sans catégorie') as category_name,sum(i.quantity) as quantity,
        sum(i.quantity*i.unit_price) as ordered_items_amount
      from public.service_order_items i join public.service_orders so on so.id=i.order_id and so.restaurant_id=i.restaurant_id
      where i.restaurant_id=p_restaurant_id and coalesce(so.sent_at,so.created_at)>=p_period_start and coalesce(so.sent_at,so.created_at)<p_period_end
        and lower(coalesce(so.status,'')) not in ('cancelled','canceled','annule','annulee','void','deleted')
        and (p_employee_id is null or so.server_user_id::text=p_employee_id) and (p_product_id is null or i.product_id::text=p_product_id)
        and (p_service is null or case when extract(hour from (coalesce(so.sent_at,so.created_at) at time zone v_timezone)) between 10 and 14 then 'midi'
          when extract(hour from (coalesce(so.sent_at,so.created_at) at time zone v_timezone)) between 17 and 23 then 'soir' else 'autre' end=p_service)
      group by i.product_id,i.name_snapshot,i.category_name_snapshot order by 5 desc limit v_limit
    ) x;

  elsif p_report_id='employee_sales' then
    if exists (select 1 from public.service_orders so where so.restaurant_id=p_restaurant_id) then
      select jsonb_build_object('report_id',p_report_id,'period_start',p_period_start,'period_end',p_period_end,
        'rows',coalesce(jsonb_agg(to_jsonb(x) order by x.ordered_items_amount desc),'[]'::jsonb),'amount_semantics','ordered_items_not_cash_received')
      into v_result from (
        select so.server_user_id::text as server_user_id,coalesce(so.server_name_snapshot,'Non attribué') as employee_name,
          count(distinct so.id) as orders_count,coalesce(sum(i.quantity*i.unit_price),0) as ordered_items_amount
        from public.service_orders so left join public.service_order_items i on i.order_id=so.id and i.restaurant_id=so.restaurant_id
        where so.restaurant_id=p_restaurant_id and coalesce(so.sent_at,so.created_at)>=p_period_start and coalesce(so.sent_at,so.created_at)<p_period_end
          and lower(coalesce(so.status,'')) not in ('cancelled','canceled','annule','annulee','void','deleted')
          and (p_employee_id is null or so.server_user_id::text=p_employee_id) and (p_product_id is null or i.product_id::text=p_product_id)
          and (p_service is null or case when extract(hour from (coalesce(so.sent_at,so.created_at) at time zone v_timezone)) between 10 and 14 then 'midi'
            when extract(hour from (coalesce(so.sent_at,so.created_at) at time zone v_timezone)) between 17 and 23 then 'soir' else 'autre' end=p_service)
        group by so.server_user_id,so.server_name_snapshot order by 4 desc limit v_limit
      ) x;
    else
      select jsonb_build_object('report_id',p_report_id,'period_start',p_period_start,'period_end',p_period_end,
        'rows',coalesce(jsonb_agg(to_jsonb(x) order by x.ordered_items_amount desc),'[]'::jsonb),
        'amount_semantics','ordered_items_not_cash_received','source','restaurant_app_state.serviceOrders')
      into v_result
      from (
        select
          coalesce(emp.employee_id, nullif(trim(o->>'employeeName'),''), 'unassigned') as server_user_id,
          coalesce(nullif(trim(o->>'employeeName'),''),'Non attribué') as employee_name,
          count(distinct coalesce(o->>'id', md5(o::text))) as orders_count,
          coalesce(sum(
            case when jsonb_typeof(i)='object'
              then greatest(coalesce((i->>'quantity')::numeric,0),0) * greatest(coalesce((i->>'price')::numeric,0),0)
              else 0 end
          ),0) as ordered_items_amount
        from public.restaurant_app_state state
        cross join lateral jsonb_array_elements(
          case when jsonb_typeof(state.payload->'serviceOrders')='array'
            then state.payload->'serviceOrders' else '[]'::jsonb end
        ) o
        left join lateral jsonb_array_elements(
          case when jsonb_typeof(o->'items')='array' then o->'items' else '[]'::jsonb end
        ) i on true
        left join lateral (
          select e->>'id' as employee_id
          from jsonb_array_elements(
            case when jsonb_typeof(state.payload->'employees')='array'
              then state.payload->'employees' else '[]'::jsonb end
          ) e
          where lower(trim(concat_ws(' ',nullif(trim(e->>'firstName'),''),nullif(trim(e->>'lastName'),''))))
            = lower(trim(coalesce(o->>'employeeName','')))
          limit 1
        ) emp on true
        where state.restaurant_id=p_restaurant_id
          and coalesce(nullif(o->>'serverSentAt','')::timestamptz,nullif(o->>'createdAt','')::timestamptz)>=p_period_start
          and coalesce(nullif(o->>'serverSentAt','')::timestamptz,nullif(o->>'createdAt','')::timestamptz)<p_period_end
          and lower(coalesce(o->>'status','')) not in ('cancelled','canceled','annule','annulee','void','deleted')
          and (p_employee_id is null or coalesce(emp.employee_id,nullif(trim(o->>'employeeName'),''),'unassigned')=p_employee_id)
          and (p_product_id is null or i->>'productId'=p_product_id)
          and (p_service is null or case
            when extract(hour from (coalesce(nullif(o->>'serverSentAt','')::timestamptz,nullif(o->>'createdAt','')::timestamptz) at time zone v_timezone)) between 10 and 14 then 'midi'
            when extract(hour from (coalesce(nullif(o->>'serverSentAt','')::timestamptz,nullif(o->>'createdAt','')::timestamptz) at time zone v_timezone)) between 17 and 23 then 'soir'
            else 'autre' end=p_service)
        group by 1,2
        order by 4 desc
        limit v_limit
      ) x;
    end if;

  elsif p_report_id='stock_movements' then
    select jsonb_build_object('report_id',p_report_id,'period_start',p_period_start,'period_end',p_period_end,
      'rows',coalesce(jsonb_agg(to_jsonb(x) order by x.movement_count desc),'[]'::jsonb))
    into v_result from (
      select coalesce(sp.name,'Produit supprimé') as product_name,coalesce(sm.reason,'Non précisé') as reason,
        count(*) as movement_count,sum(sm.quantity_change) as net_quantity_change
      from public.stock_movements sm left join public.stock_products sp on sp.id=sm.product_id and sp.restaurant_id=sm.restaurant_id
      where sm.restaurant_id=p_restaurant_id and sm.created_at>=p_period_start and sm.created_at<p_period_end
        and (p_product_id is null or sm.product_id::text=p_product_id)
      group by 1,2 order by 3 desc limit v_limit
    ) x;

  elsif p_report_id='reservations' then
    select jsonb_build_object('report_id',p_report_id,'period_start',p_period_start,'period_end',p_period_end,
      'reservations_count',count(*),'guests_count',coalesce(sum(r.guests),0),
      'rows',coalesce((select jsonb_agg(to_jsonb(y) order by y.booking_day) from (
        select (r2.booking_at at time zone v_timezone)::date as booking_day,coalesce(r2.status,'Non précisé') as status,
          count(*) as reservations_count,sum(r2.guests) as guests_count
        from public.reservations r2 where r2.restaurant_id=p_restaurant_id and r2.booking_at>=p_period_start and r2.booking_at<p_period_end
          and (p_service is null or case when extract(hour from (r2.booking_at at time zone v_timezone)) between 10 and 14 then 'midi'
            when extract(hour from (r2.booking_at at time zone v_timezone)) between 17 and 23 then 'soir' else 'autre' end=p_service)
        group by 1,2
      ) y),'[]'::jsonb))
    into v_result from public.reservations r
    where r.restaurant_id=p_restaurant_id and r.booking_at>=p_period_start and r.booking_at<p_period_end
      and (p_service is null or case when extract(hour from (r.booking_at at time zone v_timezone)) between 10 and 14 then 'midi'
        when extract(hour from (r.booking_at at time zone v_timezone)) between 17 and 23 then 'soir' else 'autre' end=p_service);
  end if;
  insert into public.restaurant_analytics_audit(restaurant_id,user_id,event_type,report_id,period_start,period_end)
  values(p_restaurant_id,(select auth.uid()),'report_view',p_report_id,p_period_start,p_period_end);
  return coalesce(v_result,'{}'::jsonb);
end;
$$;
REVOKE ALL ON FUNCTION public.atlas_analytics_get_filtered_report(uuid,text,timestamptz,timestamptz,integer,text,text,text) FROM public,anon;
GRANT EXECUTE ON FUNCTION public.atlas_analytics_get_filtered_report(uuid,text,timestamptz,timestamptz,integer,text,text,text) TO authenticated;
