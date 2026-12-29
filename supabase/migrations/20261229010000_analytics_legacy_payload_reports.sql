-- Complete Analytics legacy-payload fallback for reports whose normalized tables are not populated.
-- Never estimate historical VAT from today's category/product settings.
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
    if exists (select 1 from public.service_orders so where so.restaurant_id=p_restaurant_id) then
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
    else
      select jsonb_build_object('report_id',p_report_id,'period_start',p_period_start,'period_end',p_period_end,
        'orders_count',count(distinct coalesce(o->>'id',md5(o::text))),
        'ordered_items_amount',coalesce(sum(greatest(coalesce(nullif(i->>'quantity','')::numeric,0),0)*greatest(coalesce(nullif(i->>'price','')::numeric,0),0)),0),
        'items_count',coalesce(sum(greatest(coalesce(nullif(i->>'quantity','')::numeric,0),0)),0),
        'employees_count',count(distinct coalesce(emp.employee_id,nullif(trim(o->>'employeeName'),''))),
        'currency',(select currency from public.restaurants where id=p_restaurant_id),
        'amount_semantics','ordered_items_not_cash_received','source','restaurant_app_state.serviceOrders')
      into v_result
      from public.restaurant_app_state state
      cross join lateral jsonb_array_elements(case when jsonb_typeof(state.payload->'serviceOrders')='array' then state.payload->'serviceOrders' else '[]'::jsonb end) o
      left join lateral jsonb_array_elements(case when jsonb_typeof(o->'items')='array' then o->'items' else '[]'::jsonb end) i on true
      left join lateral (
        select e->>'id' as employee_id
        from jsonb_array_elements(case when jsonb_typeof(state.payload->'employees')='array' then state.payload->'employees' else '[]'::jsonb end) e
        where lower(trim(concat_ws(' ',nullif(trim(e->>'firstName'),''),nullif(trim(e->>'lastName'),''))))=lower(trim(coalesce(o->>'employeeName','')))
        limit 1
      ) emp on true
      where state.restaurant_id=p_restaurant_id
        and coalesce(nullif(o->>'serverSentAt','')::timestamptz,nullif(o->>'createdAt','')::timestamptz)>=p_period_start
        and coalesce(nullif(o->>'serverSentAt','')::timestamptz,nullif(o->>'createdAt','')::timestamptz)<p_period_end
        and lower(coalesce(o->>'status','')) not in ('cancelled','canceled','annule','annulee','void','deleted')
        and (p_employee_id is null or coalesce(emp.employee_id,nullif(trim(o->>'employeeName'),''),'unassigned')=p_employee_id)
        and (p_product_id is null or i->>'productId'=p_product_id)
        and (p_service is null or case when extract(hour from (coalesce(nullif(o->>'serverSentAt','')::timestamptz,nullif(o->>'createdAt','')::timestamptz) at time zone v_timezone)) between 10 and 14 then 'midi'
          when extract(hour from (coalesce(nullif(o->>'serverSentAt','')::timestamptz,nullif(o->>'createdAt','')::timestamptz) at time zone v_timezone)) between 17 and 23 then 'soir' else 'autre' end=p_service);
    end if;

  elsif p_report_id='orders_trend' then
    if exists (select 1 from public.service_orders so where so.restaurant_id=p_restaurant_id) then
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
    else
      select jsonb_build_object('report_id',p_report_id,'period_start',p_period_start,'period_end',p_period_end,
        'rows',coalesce(jsonb_agg(to_jsonb(x) order by x.day),'[]'::jsonb),
        'amount_semantics','ordered_items_not_cash_received','source','restaurant_app_state.serviceOrders')
      into v_result from (
        select (coalesce(nullif(o->>'serverSentAt','')::timestamptz,nullif(o->>'createdAt','')::timestamptz) at time zone v_timezone)::date as day,
          count(distinct coalesce(o->>'id',md5(o::text))) as orders_count,
          coalesce(sum(greatest(coalesce(nullif(i->>'quantity','')::numeric,0),0)*greatest(coalesce(nullif(i->>'price','')::numeric,0),0)),0) as ordered_items_amount
        from public.restaurant_app_state state
        cross join lateral jsonb_array_elements(case when jsonb_typeof(state.payload->'serviceOrders')='array' then state.payload->'serviceOrders' else '[]'::jsonb end) o
        left join lateral jsonb_array_elements(case when jsonb_typeof(o->'items')='array' then o->'items' else '[]'::jsonb end) i on true
        left join lateral (
          select e->>'id' as employee_id
          from jsonb_array_elements(case when jsonb_typeof(state.payload->'employees')='array' then state.payload->'employees' else '[]'::jsonb end) e
          where lower(trim(concat_ws(' ',nullif(trim(e->>'firstName'),''),nullif(trim(e->>'lastName'),''))))=lower(trim(coalesce(o->>'employeeName','')))
          limit 1
        ) emp on true
        where state.restaurant_id=p_restaurant_id
          and coalesce(nullif(o->>'serverSentAt','')::timestamptz,nullif(o->>'createdAt','')::timestamptz)>=p_period_start
          and coalesce(nullif(o->>'serverSentAt','')::timestamptz,nullif(o->>'createdAt','')::timestamptz)<p_period_end
          and lower(coalesce(o->>'status','')) not in ('cancelled','canceled','annule','annulee','void','deleted')
          and (p_employee_id is null or coalesce(emp.employee_id,nullif(trim(o->>'employeeName'),''),'unassigned')=p_employee_id)
          and (p_product_id is null or i->>'productId'=p_product_id)
          and (p_service is null or case when extract(hour from (coalesce(nullif(o->>'serverSentAt','')::timestamptz,nullif(o->>'createdAt','')::timestamptz) at time zone v_timezone)) between 10 and 14 then 'midi'
            when extract(hour from (coalesce(nullif(o->>'serverSentAt','')::timestamptz,nullif(o->>'createdAt','')::timestamptz) at time zone v_timezone)) between 17 and 23 then 'soir' else 'autre' end=p_service)
        group by 1
      ) x;
    end if;

  elsif p_report_id='products' then
    if exists (select 1 from public.service_order_items i where i.restaurant_id=p_restaurant_id) then
      select jsonb_build_object('report_id',p_report_id,'period_start',p_period_start,'period_end',p_period_end,
        'rows',coalesce(jsonb_agg(to_jsonb(x) order by x.ordered_items_amount desc),'[]'::jsonb),'amount_semantics','ordered_items_not_cash_received')
      into v_result from (
        select i.product_id::text as product_id,coalesce(i.name_snapshot,'Article sans nom') as product_name,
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
    else
      select jsonb_build_object('report_id',p_report_id,'period_start',p_period_start,'period_end',p_period_end,
        'rows',coalesce(jsonb_agg(to_jsonb(x) order by x.ordered_items_amount desc),'[]'::jsonb),
        'amount_semantics','ordered_items_not_cash_received','source','restaurant_app_state.serviceOrders')
      into v_result from (
        select i->>'productId' as product_id,coalesce(nullif(i->>'name',''),'Article sans nom') as product_name,
          coalesce(nullif(i->>'categoryName',''),'Sans catégorie') as category_name,
          sum(greatest(coalesce(nullif(i->>'quantity','')::numeric,0),0)) as quantity,
          sum(greatest(coalesce(nullif(i->>'quantity','')::numeric,0),0)*greatest(coalesce(nullif(i->>'price','')::numeric,0),0)) as ordered_items_amount
        from public.restaurant_app_state state
        cross join lateral jsonb_array_elements(case when jsonb_typeof(state.payload->'serviceOrders')='array' then state.payload->'serviceOrders' else '[]'::jsonb end) o
        cross join lateral jsonb_array_elements(case when jsonb_typeof(o->'items')='array' then o->'items' else '[]'::jsonb end) i
        left join lateral (
          select e->>'id' as employee_id
          from jsonb_array_elements(case when jsonb_typeof(state.payload->'employees')='array' then state.payload->'employees' else '[]'::jsonb end) e
          where lower(trim(concat_ws(' ',nullif(trim(e->>'firstName'),''),nullif(trim(e->>'lastName'),''))))=lower(trim(coalesce(o->>'employeeName','')))
          limit 1
        ) emp on true
        where state.restaurant_id=p_restaurant_id
          and coalesce(nullif(o->>'serverSentAt','')::timestamptz,nullif(o->>'createdAt','')::timestamptz)>=p_period_start
          and coalesce(nullif(o->>'serverSentAt','')::timestamptz,nullif(o->>'createdAt','')::timestamptz)<p_period_end
          and lower(coalesce(o->>'status','')) not in ('cancelled','canceled','annule','annulee','void','deleted')
          and (p_employee_id is null or coalesce(emp.employee_id,nullif(trim(o->>'employeeName'),''),'unassigned')=p_employee_id)
          and (p_product_id is null or i->>'productId'=p_product_id)
          and (p_service is null or case when extract(hour from (coalesce(nullif(o->>'serverSentAt','')::timestamptz,nullif(o->>'createdAt','')::timestamptz) at time zone v_timezone)) between 10 and 14 then 'midi'
            when extract(hour from (coalesce(nullif(o->>'serverSentAt','')::timestamptz,nullif(o->>'createdAt','')::timestamptz) at time zone v_timezone)) between 17 and 23 then 'soir' else 'autre' end=p_service)
        group by i->>'productId',i->>'name',i->>'categoryName'
        order by 5 desc limit v_limit
      ) x;
    end if;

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
    if exists (select 1 from public.reservations r where r.restaurant_id=p_restaurant_id) then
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
    else
      with reservation_rows as (
        select
          case when coalesce(r->>'date','') ~ '(Z|[+-][0-9]{2}:[0-9]{2})
  end if;
  insert into public.restaurant_analytics_audit(restaurant_id,user_id,event_type,report_id,period_start,period_end)
  values(p_restaurant_id,(select auth.uid()),'report_view',p_report_id,p_period_start,p_period_end);
  return coalesce(v_result,'{}'::jsonb);
end;
$$;
            then (r->>'date')::timestamptz
            else ((r->>'date')::timestamp at time zone v_timezone) end as booking_at,
          coalesce(nullif(r->>'status',''),'Non précisé') as status,
          greatest(coalesce(nullif(r->>'guests','')::integer,0),0) as guests
        from public.restaurant_app_state state
        cross join lateral jsonb_array_elements(case when jsonb_typeof(state.payload->'reservations')='array' then state.payload->'reservations' else '[]'::jsonb end) r
        where state.restaurant_id=p_restaurant_id
      )
      select jsonb_build_object('report_id',p_report_id,'period_start',p_period_start,'period_end',p_period_end,
        'reservations_count',count(*),'guests_count',coalesce(sum(guests),0),
        'rows',coalesce((select jsonb_agg(to_jsonb(y) order by y.booking_day,y.status) from (
          select (booking_at at time zone v_timezone)::date as booking_day,status,
            count(*) as reservations_count,sum(guests) as guests_count
          from reservation_rows
          where booking_at>=p_period_start and booking_at<p_period_end
            and (p_service is null or case when extract(hour from (booking_at at time zone v_timezone)) between 10 and 14 then 'midi'
              when extract(hour from (booking_at at time zone v_timezone)) between 17 and 23 then 'soir' else 'autre' end=p_service)
          group by 1,2
        ) y),'[]'::jsonb),'source','restaurant_app_state.reservations')
      into v_result from reservation_rows
      where booking_at>=p_period_start and booking_at<p_period_end
        and (p_service is null or case when extract(hour from (booking_at at time zone v_timezone)) between 10 and 14 then 'midi'
          when extract(hour from (booking_at at time zone v_timezone)) between 17 and 23 then 'soir' else 'autre' end=p_service);
    end if;
  end if;
  insert into public.restaurant_analytics_audit(restaurant_id,user_id,event_type,report_id,period_start,period_end)
  values(p_restaurant_id,(select auth.uid()),'report_view',p_report_id,p_period_start,p_period_end);
  return coalesce(v_result,'{}'::jsonb);
end;
$$;
REVOKE ALL ON FUNCTION public.atlas_analytics_get_filtered_report(uuid,text,timestamptz,timestamptz,integer,text,text,text) FROM public,anon;
GRANT EXECUTE ON FUNCTION public.atlas_analytics_get_filtered_report(uuid,text,timestamptz,timestamptz,integer,text,text,text) TO authenticated;

CREATE OR REPLACE FUNCTION public.atlas_analytics_get_tax_report(
  p_restaurant_id uuid,p_period_start timestamptz,p_period_end timestamptz
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_result jsonb;
  v_normalized_count bigint;
BEGIN
  IF (SELECT auth.uid()) IS NULL OR NOT private.has_analytics_permission(p_restaurant_id,'analytics.tax') THEN
    RAISE EXCEPTION 'Accès à l''analyse TVA refusé.' USING ERRCODE='42501';
  END IF;
  IF p_period_start IS NULL OR p_period_end IS NULL OR p_period_end<=p_period_start
     OR p_period_end-p_period_start>interval '731 days' THEN
    RAISE EXCEPTION 'Période invalide.' USING ERRCODE='22023';
  END IF;
  SELECT count(*) INTO v_normalized_count
  FROM public.service_order_items i
  JOIN public.service_orders so ON so.id=i.order_id AND so.restaurant_id=i.restaurant_id
  WHERE i.restaurant_id=p_restaurant_id
    AND coalesce(so.sent_at,so.created_at)>=p_period_start AND coalesce(so.sent_at,so.created_at)<p_period_end
    AND lower(coalesce(so.status,'')) NOT IN ('cancelled','canceled','annule','annulee','void','deleted');
  IF v_normalized_count>0 THEN
    SELECT jsonb_build_object(
      'known_lines',count(*) FILTER (WHERE i.vat_rate_snapshot IS NOT NULL),
      'unknown_lines',count(*) FILTER (WHERE i.vat_rate_snapshot IS NULL),
      'rows',coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.vat_rate_snapshot),'[]'::jsonb)
    ) INTO v_result
    FROM (
      SELECT i.vat_rate_snapshot,
        sum(i.quantity*i.unit_price-i.discount_amount_snapshot) AS amount_including_tax,
        sum(coalesce(i.vat_amount_snapshot,
          CASE WHEN i.vat_rate_snapshot IS NOT NULL THEN
            (i.quantity*i.unit_price-i.discount_amount_snapshot)*i.vat_rate_snapshot/(100+i.vat_rate_snapshot)
          ELSE NULL END)) AS vat_amount,
        count(*) AS line_count
      FROM public.service_order_items i
      JOIN public.service_orders so ON so.id=i.order_id AND so.restaurant_id=i.restaurant_id
      WHERE i.restaurant_id=p_restaurant_id
        AND coalesce(so.sent_at,so.created_at)>=p_period_start AND coalesce(so.sent_at,so.created_at)<p_period_end
        AND lower(coalesce(so.status,'')) NOT IN ('cancelled','canceled','annule','annulee','void','deleted')
      GROUP BY i.vat_rate_snapshot
    ) x;
  ELSE
    WITH legacy_lines AS (
      SELECT
        greatest(coalesce(nullif(i->>'quantity','')::numeric,0),0) AS quantity,
        greatest(coalesce(nullif(i->>'price','')::numeric,0),0) AS unit_price
      FROM public.restaurant_app_state state
      CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(state.payload->'serviceOrders')='array' THEN state.payload->'serviceOrders' ELSE '[]'::jsonb END
      ) o
      CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(o->'items')='array' THEN o->'items' ELSE '[]'::jsonb END
      ) i
      WHERE state.restaurant_id=p_restaurant_id
        AND coalesce(nullif(o->>'serverSentAt','')::timestamptz,nullif(o->>'createdAt','')::timestamptz)>=p_period_start
        AND coalesce(nullif(o->>'serverSentAt','')::timestamptz,nullif(o->>'createdAt','')::timestamptz)<p_period_end
        AND lower(coalesce(o->>'status','')) NOT IN ('cancelled','canceled','annule','annulee','void','deleted')
    )
    SELECT jsonb_build_object(
      'known_lines',0,
      'unknown_lines',count(*),
      'rows',CASE WHEN count(*)=0 THEN '[]'::jsonb ELSE jsonb_build_array(jsonb_build_object(
        'vat_rate_snapshot',NULL,
        'amount_including_tax',sum(quantity*unit_price),
        'vat_amount',NULL,
        'line_count',count(*)
      )) END,
      'source','restaurant_app_state.serviceOrders',
      'vat_notice','Taux historiques absents des anciennes lignes : TVA non reconstituée.'
    ) INTO v_result FROM legacy_lines;
  END IF;
  RETURN coalesce(v_result,'{}'::jsonb);
END;
$$;
REVOKE ALL ON FUNCTION public.atlas_analytics_get_tax_report(uuid,timestamptz,timestamptz) FROM public,anon;
GRANT EXECUTE ON FUNCTION public.atlas_analytics_get_tax_report(uuid,timestamptz,timestamptz) TO authenticated;
