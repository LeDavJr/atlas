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
     or not private.has_analytics_permission(p_restaurant_id, 'analytics.access')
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


-- Align server-side employee report authorization with the UI and exclude cancelled orders from option sales.
create or replace function public.atlas_analytics_get_extended_report(
  p_restaurant_id uuid,p_report_id text,p_period_start timestamptz,p_period_end timestamptz,p_limit integer default 100
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare v_orders jsonb := '[]'::jsonb; v_result jsonb; v_limit integer:=greatest(1,least(coalesce(p_limit,100),500));
begin
  if auth.uid() is null then raise exception 'Authentification requise.' using errcode='42501'; end if;
  if p_period_start is null or p_period_end is null or p_period_end<=p_period_start or p_period_end-p_period_start>interval '731 days' then
    raise exception 'Période invalide.' using errcode='22023';
  end if;
  if not private.has_analytics_permission(p_restaurant_id,'analytics.access') then
    raise exception 'Accès à l''analyse refusé.' using errcode='42501';
  end if;
  if p_report_id in ('product_sales_employee','options_sales_employee') then
    if not private.has_analytics_permission(p_restaurant_id,'analytics.sales.employee') then raise exception 'Accès aux ventes par employé refusé.' using errcode='42501'; end if;
  elsif p_report_id in ('product_sales_summary','options_sales_summary','production_time') then
    if not private.has_analytics_permission(p_restaurant_id,'analytics.sales') then raise exception 'Accès aux ventes refusé.' using errcode='42501'; end if;
  elsif p_report_id in ('product_cancellations','order_cancellations','discounts_summary','discounts_external','discounts_internal','offers_summary') then
    if not private.has_analytics_permission(p_restaurant_id,'analytics.sales') then raise exception 'Accès aux ventes refusé.' using errcode='42501'; end if;
  elsif p_report_id='payment_cancellations' then
    if not private.has_analytics_permission(p_restaurant_id,'analytics.cash') then raise exception 'Accès aux encaissements refusé.' using errcode='42501'; end if;
  elsif p_report_id='losses' then
    if not private.has_analytics_permission(p_restaurant_id,'analytics.stock') then raise exception 'Accès aux stocks refusé.' using errcode='42501'; end if;
  else raise exception 'Rapport inconnu.' using errcode='22023';
  end if;

  select coalesce(jsonb_agg(order_json),'[]'::jsonb) into v_orders from (
    select distinct on (order_key) order_key,order_json from (
      select coalesce(nullif(o->>'id',''),md5(o::text)) order_key,o order_json,0 priority
      from public.restaurant_app_state s cross join lateral jsonb_array_elements(case when jsonb_typeof(s.payload->'serviceOrders')='array' then s.payload->'serviceOrders' else '[]'::jsonb end) o
      where s.restaurant_id=p_restaurant_id
      union all
      select coalesce(nullif(o->>'id',''),md5(o::text)),o,1
      from public.restaurant_app_state s
      cross join lateral jsonb_each(case when jsonb_typeof(s.payload->'employeePadSessionsByEmployee')='object' then s.payload->'employeePadSessionsByEmployee' else '{}'::jsonb end) e
      cross join lateral (select value session from jsonb_array_elements(case when jsonb_typeof(e.value->'activeTables')='array' then e.value->'activeTables' else '[]'::jsonb end)
        union all select value from jsonb_array_elements(case when jsonb_typeof(e.value->'completedOrders')='array' then e.value->'completedOrders' else '[]'::jsonb end)) sessions
      cross join lateral jsonb_array_elements(case when jsonb_typeof(sessions.session->'sentOrders')='array' then sessions.session->'sentOrders' else '[]'::jsonb end) o
      where s.restaurant_id=p_restaurant_id
    ) all_orders order by order_key,priority
  ) unique_orders;

  if p_report_id in ('product_sales_summary','product_sales_employee') then
    select jsonb_build_object('report_id',p_report_id,'rows',coalesce(jsonb_agg(to_jsonb(x) order by x.amount_cents desc),'[]'::jsonb))
    into v_result from (
      select coalesce(i->>'productId','unknown') product_id,coalesce(i->>'name','Article') product_name,
        coalesce(i->>'categoryName','Sans catégorie') category_name,
        case when p_report_id='product_sales_employee' then coalesce(o->>'employeeName','Non attribué') else null end employee_name,
        sum(greatest(coalesce(nullif(i->>'quantity','')::numeric,0),0)) quantity,
        round(sum(greatest(coalesce(nullif(i->>'quantity','')::numeric,0),0)*greatest(coalesce(nullif(i->>'price','')::numeric,0),0))*100)::bigint amount_cents
      from jsonb_array_elements(v_orders) o cross join lateral jsonb_array_elements(case when jsonb_typeof(o->'items')='array' then o->'items' else '[]'::jsonb end) i
      where coalesce(nullif(o->>'serverSentAt','')::timestamptz,nullif(o->>'createdAt','')::timestamptz)>=p_period_start
        and coalesce(nullif(o->>'serverSentAt','')::timestamptz,nullif(o->>'createdAt','')::timestamptz)<p_period_end
        and lower(coalesce(o->>'status','')) not in ('cancelled','canceled','annule','annulee','void','deleted')
      group by 1,2,3,4 order by 6 desc limit v_limit
    ) x;
  elsif p_report_id in ('options_sales_summary','options_sales_employee') then
    select jsonb_build_object('report_id',p_report_id,'rows',coalesce(jsonb_agg(to_jsonb(x) order by x.amount_cents desc),'[]'::jsonb))
    into v_result from (
      select coalesce(opt->>'id','unknown') option_id,coalesce(opt->>'groupName','Sans groupe') group_name,
        coalesce(opt->>'name','Option') option_name,
        case when p_report_id='options_sales_employee' then coalesce(o->>'employeeName','Non attribué') else null end employee_name,
        count(*) line_count,sum(greatest(coalesce(nullif(i->>'quantity','')::numeric,0),0)) quantity,
        round(sum(greatest(coalesce(nullif(i->>'quantity','')::numeric,0),0)*greatest(coalesce(nullif(opt->>'price','')::numeric,0),0))*100)::bigint amount_cents
      from jsonb_array_elements(v_orders) o
      cross join lateral jsonb_array_elements(case when jsonb_typeof(o->'items')='array' then o->'items' else '[]'::jsonb end) i
      cross join lateral jsonb_array_elements(case when jsonb_typeof(i->'options')='array' then i->'options' else '[]'::jsonb end) opt
      where coalesce(nullif(o->>'serverSentAt','')::timestamptz,nullif(o->>'createdAt','')::timestamptz)>=p_period_start
        and coalesce(nullif(o->>'serverSentAt','')::timestamptz,nullif(o->>'createdAt','')::timestamptz)<p_period_end
        and lower(coalesce(o->>'status','')) not in ('cancelled','canceled','annule','annulee','void','deleted')
      group by 1,2,3,4 order by 7 desc limit v_limit
    ) x;
  elsif p_report_id='production_time' then
    select jsonb_build_object('report_id',p_report_id,'rows',coalesce(jsonb_agg(to_jsonb(x) order by x.average_seconds desc),'[]'::jsonb))
    into v_result from (
      select coalesce(st.key,'poste') station_id,
        coalesce(st.key,'Poste') station_name,count(*) line_count,
        round(avg(extract(epoch from (nullif(o->'stationCompletedAt'->>st.key,'')::timestamptz-nullif(o->'stationReceivedAt'->>st.key,'')::timestamptz)))::numeric,1) average_seconds,
        round(sum(extract(epoch from (nullif(o->'stationCompletedAt'->>st.key,'')::timestamptz-nullif(o->'stationReceivedAt'->>st.key,'')::timestamptz)))::numeric,1) total_seconds
      from jsonb_array_elements(v_orders) o
      cross join lateral jsonb_each(case when jsonb_typeof(o->'stationReceivedAt')='object' then o->'stationReceivedAt' else '{}'::jsonb end) st
      where nullif(o->'stationCompletedAt'->>st.key,'') is not null
        and nullif(st.value#>>'{}','') is not null
        and nullif(o->'stationCompletedAt'->>st.key,'')::timestamptz>=nullif(st.value#>>'{}','')::timestamptz
        and coalesce(nullif(o->>'serverSentAt','')::timestamptz,nullif(o->>'createdAt','')::timestamptz)>=p_period_start
        and coalesce(nullif(o->>'serverSentAt','')::timestamptz,nullif(o->>'createdAt','')::timestamptz)<p_period_end
      group by st.key
    ) x;
  else
    select jsonb_build_object('report_id',p_report_id,'event_count',count(*),
      'total_quantity',coalesce(sum(quantity),0),'total_amount_cents',coalesce(sum(amount_cents),0),
      'rows',coalesce((select jsonb_agg(to_jsonb(x) order by x.happened_at desc) from (
        select event_type,happened_at,employee_name,product_name,quantity,amount_cents,reason,metadata
        from public.restaurant_analytics_events
        where restaurant_id=p_restaurant_id and happened_at>=p_period_start and happened_at<p_period_end
          and case p_report_id
            when 'product_cancellations' then event_type='product_cancelled'
            when 'order_cancellations' then event_type='order_cancelled'
            when 'payment_cancellations' then event_type='payment_cancelled'
            when 'discounts_summary' then event_type='discount'
            when 'discounts_external' then event_type='discount' and metadata->>'scope'='external'
            when 'discounts_internal' then event_type='discount' and metadata->>'scope'='internal'
            when 'offers_summary' then event_type='offer'
            when 'losses' then event_type='loss' else false end
        order by happened_at desc limit v_limit
      ) x),'[]'::jsonb))
    into v_result from public.restaurant_analytics_events
    where restaurant_id=p_restaurant_id and happened_at>=p_period_start and happened_at<p_period_end
      and case p_report_id
        when 'product_cancellations' then event_type='product_cancelled'
        when 'order_cancellations' then event_type='order_cancelled'
        when 'payment_cancellations' then event_type='payment_cancelled'
        when 'discounts_summary' then event_type='discount'
        when 'discounts_external' then event_type='discount' and metadata->>'scope'='external'
        when 'discounts_internal' then event_type='discount' and metadata->>'scope'='internal'
        when 'offers_summary' then event_type='offer'
        when 'losses' then event_type='loss' else false end;
  end if;
  insert into public.restaurant_analytics_audit(restaurant_id,user_id,event_type,report_id,period_start,period_end)
  values(p_restaurant_id,auth.uid(),'report_view',p_report_id,p_period_start,p_period_end);
  return coalesce(v_result,'{}'::jsonb);
end;
$$;
revoke all on function public.atlas_analytics_get_extended_report(uuid,text,timestamptz,timestamptz,integer) from public, anon;
grant execute on function public.atlas_analytics_get_extended_report(uuid,text,timestamptz,timestamptz,integer) to authenticated;


-- Preserve distinct duplicate product lines in analytics events and aggregate quantity deltas by product.
create or replace function public.atlas_analytics_capture_state_events()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_order jsonb;
  v_old_order jsonb;
  v_item jsonb;
  v_item_ordinal bigint;
  v_old_item jsonb;
  v_item_id text;
  v_old_qty numeric;
  v_new_qty numeric;
  v_old_amount numeric;
  v_new_amount numeric;
  v_now timestamptz := now();
  v_movement jsonb;
  v_type text;
  v_reason text;
  v_amount numeric;
begin
  -- Snapshot only explicit events. Never infer a discount, offer or cancellation
  -- from a missing field or from an ordinary table close.
  for v_order in
    select value from jsonb_array_elements(
      case when jsonb_typeof(new.payload->'serviceOrders')='array'
        then new.payload->'serviceOrders' else '[]'::jsonb end
    )
  loop
    v_old_order := null;
    if tg_op='UPDATE' and jsonb_typeof(old.payload->'serviceOrders')='array' then
      select value into v_old_order
      from jsonb_array_elements(old.payload->'serviceOrders')
      where value->>'id'=v_order->>'id' limit 1;
    end if;

    if lower(coalesce(v_order->>'cancelled','false')) in ('true','1','yes')
       or lower(coalesce(v_order->>'voided','false')) in ('true','1','yes')
       or lower(coalesce(v_order->>'status','')) in ('cancelled','canceled','annule','annulee','void','deleted') then
      insert into public.restaurant_analytics_events(
        restaurant_id,event_type,source_event_id,happened_at,employee_name,amount_cents,reason,metadata
      ) values (
        new.restaurant_id,'order_cancelled',
        'order-cancel:'||coalesce(v_order->>'id',md5(v_order::text)),
        coalesce(nullif(v_order->>'cancelledAt','')::timestamptz,v_now),
        nullif(v_order->>'employeeName',''),
        round(coalesce((v_order->>'total')::numeric,0)*100)::bigint,
        coalesce(nullif(v_order->>'cancellationReason',''),'Annulation de commande'),
        jsonb_build_object('table_name',v_order->>'tableName','order_id',v_order->>'id')
      ) on conflict (restaurant_id,source_event_id) do nothing;
    end if;

    if v_old_order is not null and jsonb_typeof(v_old_order->'items')='array' then
      for v_old_item in select value from jsonb_array_elements(v_old_order->'items')
      loop
        v_item_id := coalesce(nullif(v_old_item->>'productId',''),nullif(v_old_item->>'id',''),md5(v_old_item::text));
        v_item := null;
        select value into v_item
        from jsonb_array_elements(case when jsonb_typeof(v_order->'items')='array' then v_order->'items' else '[]'::jsonb end)
        where coalesce(nullif(value->>'productId',''),nullif(value->>'id',''),md5(value::text))=v_item_id
        limit 1;
        v_old_qty := (
          select coalesce(sum(greatest(coalesce(nullif(line->>'quantity','')::numeric,0),0)),0)
          from jsonb_array_elements(v_old_order->'items') line
          where coalesce(nullif(line->>'productId',''),nullif(line->>'id',''),md5(line::text))=v_item_id
        );
        v_new_qty := (
          select coalesce(sum(greatest(coalesce(nullif(line->>'quantity','')::numeric,0),0)),0)
          from jsonb_array_elements(case when jsonb_typeof(v_order->'items')='array' then v_order->'items' else '[]'::jsonb end) line
          where coalesce(nullif(line->>'productId',''),nullif(line->>'id',''),md5(line::text))=v_item_id
        );
        v_old_amount := (
          select coalesce(sum(greatest(coalesce(nullif(line->>'quantity','')::numeric,0),0)*greatest(coalesce(nullif(line->>'price','')::numeric,0),0)),0)
          from jsonb_array_elements(v_old_order->'items') line
          where coalesce(nullif(line->>'productId',''),nullif(line->>'id',''),md5(line::text))=v_item_id
        );
        v_new_amount := (
          select coalesce(sum(greatest(coalesce(nullif(line->>'quantity','')::numeric,0),0)*greatest(coalesce(nullif(line->>'price','')::numeric,0),0)),0)
          from jsonb_array_elements(case when jsonb_typeof(v_order->'items')='array' then v_order->'items' else '[]'::jsonb end) line
          where coalesce(nullif(line->>'productId',''),nullif(line->>'id',''),md5(line::text))=v_item_id
        );
        if v_old_qty>v_new_qty then
          insert into public.restaurant_analytics_events(
            restaurant_id,event_type,source_event_id,happened_at,employee_name,product_id,product_name,
            quantity,amount_cents,reason,metadata
          ) values (
            new.restaurant_id,'product_cancelled',
            'product-cancel:'||coalesce(v_order->>'id','')||':'||v_item_id||':'||v_old_qty::text||':'||v_new_qty::text||':'||coalesce(v_order->>'updatedAt',v_order->>'serverSentAt',''),
            v_now,nullif(v_order->>'employeeName',''),v_old_item->>'productId',
            coalesce(v_old_item->>'name','Article'),v_old_qty-v_new_qty,
            round(greatest(0,v_old_amount-v_new_amount)*100)::bigint,
            'Article retiré ou quantité réduite',
            jsonb_build_object('order_id',v_order->>'id','table_name',v_order->>'tableName')
          ) on conflict (restaurant_id,source_event_id) do nothing;
        end if;
      end loop;
    end if;

    -- Record only explicit discount/offer fields present on a line.
    if jsonb_typeof(v_order->'items')='array' then
      for v_item, v_item_ordinal in
        select value, ordinality
        from jsonb_array_elements(v_order->'items') with ordinality
      loop
        v_amount := coalesce(nullif(v_item->>'discountAmount','')::numeric, nullif(v_item->>'discount','')::numeric, 0);
        if v_amount>0 then
          insert into public.restaurant_analytics_events(
            restaurant_id,event_type,source_event_id,happened_at,employee_name,product_id,product_name,
            quantity,amount_cents,reason,metadata
          ) values (
            new.restaurant_id,'discount',
            'discount:'||coalesce(v_order->>'id','')||':'||coalesce(v_item->>'productId',md5(v_item::text))||':'||v_item_ordinal::text,
            coalesce(nullif(v_order->>'updatedAt','')::timestamptz,v_now),
            nullif(v_order->>'employeeName',''),v_item->>'productId',coalesce(v_item->>'name','Article'),
            greatest(coalesce(nullif(v_item->>'quantity','')::numeric,0),0),round(v_amount*100)::bigint,
            'Remise explicite',jsonb_build_object('order_id',v_order->>'id','table_name',v_order->>'tableName')
          ) on conflict (restaurant_id,source_event_id) do update set
            happened_at=excluded.happened_at, quantity=excluded.quantity, amount_cents=excluded.amount_cents,
            reason=excluded.reason, metadata=excluded.metadata;
        end if;
        if lower(coalesce(v_item->>'offered','false')) in ('true','1','yes') or lower(coalesce(v_item->>'isOffered','false')) in ('true','1','yes') then
          insert into public.restaurant_analytics_events(
            restaurant_id,event_type,source_event_id,happened_at,employee_name,product_id,product_name,
            quantity,amount_cents,reason,metadata
          ) values (
            new.restaurant_id,'offer',
            'offer:'||coalesce(v_order->>'id','')||':'||coalesce(v_item->>'productId',md5(v_item::text))||':'||v_item_ordinal::text,
            coalesce(nullif(v_order->>'updatedAt','')::timestamptz,v_now),
            nullif(v_order->>'employeeName',''),v_item->>'productId',coalesce(v_item->>'name','Article'),
            greatest(coalesce(nullif(v_item->>'quantity','')::numeric,0),0),
            round(greatest(coalesce(nullif(v_item->>'quantity','')::numeric,0),0)*greatest(coalesce(nullif(v_item->>'price','')::numeric,0),0)*100)::bigint,
            'Article offert',jsonb_build_object('order_id',v_order->>'id','table_name',v_order->>'tableName')
          ) on conflict (restaurant_id,source_event_id) do update set
            happened_at=excluded.happened_at, quantity=excluded.quantity, amount_cents=excluded.amount_cents,
            reason=excluded.reason, metadata=excluded.metadata;
        end if;
      end loop;

      -- If a previously recorded discount or offer is removed from a line, zero its
      -- existing event instead of leaving stale revenue reductions in analytics.
      update public.restaurant_analytics_events e
      set quantity=0, amount_cents=0, reason='Remise retirée', happened_at=v_now
      where e.restaurant_id=new.restaurant_id and e.event_type='discount'
        and e.metadata->>'order_id'=v_order->>'id'
        and not exists (
          select 1 from jsonb_array_elements(v_order->'items') with ordinality current_item(value,ordinality)
          where 'discount:'||coalesce(v_order->>'id','')||':'||coalesce(current_item.value->>'productId',md5(current_item.value::text))||':'||current_item.ordinality::text=e.source_event_id
            and coalesce(nullif(current_item.value->>'discountAmount','')::numeric,nullif(current_item.value->>'discount','')::numeric,0)>0
        );
      update public.restaurant_analytics_events e
      set quantity=0, amount_cents=0, reason='Offre retirée', happened_at=v_now
      where e.restaurant_id=new.restaurant_id and e.event_type='offer'
        and e.metadata->>'order_id'=v_order->>'id'
        and not exists (
          select 1 from jsonb_array_elements(v_order->'items') with ordinality current_item(value,ordinality)
          where 'offer:'||coalesce(v_order->>'id','')||':'||coalesce(current_item.value->>'productId',md5(current_item.value::text))||':'||current_item.ordinality::text=e.source_event_id
            and (lower(coalesce(current_item.value->>'offered','false')) in ('true','1','yes') or lower(coalesce(current_item.value->>'isOffered','false')) in ('true','1','yes'))
        );
    end if;
  end loop;

  -- Stock losses are captured from the existing stock movement ledger.
  if jsonb_typeof(new.payload->'stockMovements')='array' then
    for v_movement in select value from jsonb_array_elements(new.payload->'stockMovements')
    loop
      v_reason := lower(coalesce(v_movement->>'reason',''));
      if v_reason like '%perte%' or v_reason like '%casse%' or v_reason like '%gaspillage%' then
        insert into public.restaurant_analytics_events(
          restaurant_id,event_type,source_event_id,happened_at,employee_name,product_id,product_name,
          quantity,reason,metadata
        ) values (
          new.restaurant_id,'loss','loss:'||coalesce(v_movement->>'id',md5(v_movement::text)),
          coalesce(nullif(v_movement->>'createdAt','')::timestamptz,v_now),
          nullif(v_movement->>'employeeName',''),v_movement->>'productId',
          coalesce(v_movement->>'productName','Article'),
          abs(coalesce(nullif(v_movement->>'quantityChange','')::numeric,0)),
          coalesce(v_movement->>'reason','Perte'),
          jsonb_build_object('unit',v_movement->>'unit')
        ) on conflict (restaurant_id,source_event_id) do nothing;
      end if;
    end loop;
  end if;
  return new;
end;
$$;