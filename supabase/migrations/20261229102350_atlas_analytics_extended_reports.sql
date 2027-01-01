-- ATLAS Analytics: extended operational reports and immutable event history.
create table if not exists public.restaurant_analytics_events (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references public.restaurants(id) on delete cascade,
  event_type text not null check (event_type in ('product_cancelled','order_cancelled','payment_cancelled','discount','offer','loss')),
  source_event_id text not null,
  happened_at timestamptz not null,
  employee_name text,
  product_id text,
  product_name text,
  quantity numeric,
  amount_cents bigint,
  reason text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  unique (restaurant_id, source_event_id)
);
create index if not exists restaurant_analytics_events_report_idx
  on public.restaurant_analytics_events(restaurant_id,event_type,happened_at desc);
alter table public.restaurant_analytics_events enable row level security;
drop policy if exists restaurant_analytics_events_read on public.restaurant_analytics_events;
create policy restaurant_analytics_events_read on public.restaurant_analytics_events
 for select to authenticated using (
   private.has_analytics_permission(restaurant_id,'analytics.access')
   and (
     (event_type in ('product_cancelled','order_cancelled','discount','offer') and private.has_analytics_permission(restaurant_id,'analytics.sales'))
     or (event_type='payment_cancelled' and private.has_analytics_permission(restaurant_id,'analytics.cash'))
     or (event_type='loss' and private.has_analytics_permission(restaurant_id,'analytics.stock'))
   )
 );

create or replace function public.atlas_analytics_capture_state_events()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_order jsonb;
  v_old_order jsonb;
  v_item jsonb;
  v_old_item jsonb;
  v_item_id text;
  v_old_qty numeric;
  v_new_qty numeric;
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
        v_old_qty := greatest(coalesce(nullif(v_old_item->>'quantity','')::numeric,0),0);
        v_new_qty := greatest(coalesce(nullif(v_item->>'quantity','')::numeric,0),0);
        if v_old_qty>v_new_qty then
          insert into public.restaurant_analytics_events(
            restaurant_id,event_type,source_event_id,happened_at,employee_name,product_id,product_name,
            quantity,amount_cents,reason,metadata
          ) values (
            new.restaurant_id,'product_cancelled',
            'product-cancel:'||coalesce(v_order->>'id','')||':'||v_item_id||':'||v_old_qty::text||':'||v_new_qty::text||':'||coalesce(v_order->>'updatedAt',v_order->>'serverSentAt',''),
            v_now,nullif(v_order->>'employeeName',''),v_old_item->>'productId',
            coalesce(v_old_item->>'name','Article'),v_old_qty-v_new_qty,
            round((v_old_qty-v_new_qty)*coalesce((v_old_item->>'price')::numeric,0)*100)::bigint,
            'Article retiré ou quantité réduite',
            jsonb_build_object('order_id',v_order->>'id','table_name',v_order->>'tableName')
          ) on conflict (restaurant_id,source_event_id) do nothing;
        end if;
      end loop;
    end if;

    -- Record only explicit discount/offer fields present on a line.
    if jsonb_typeof(v_order->'items')='array' then
      for v_item in select value from jsonb_array_elements(v_order->'items')
      loop
        v_amount := coalesce(nullif(v_item->>'discountAmount','')::numeric, nullif(v_item->>'discount','')::numeric, 0);
        if v_amount>0 then
          insert into public.restaurant_analytics_events(
            restaurant_id,event_type,source_event_id,happened_at,employee_name,product_id,product_name,
            quantity,amount_cents,reason,metadata
          ) values (
            new.restaurant_id,'discount',
            'discount:'||coalesce(v_order->>'id','')||':'||coalesce(v_item->>'productId',md5(v_item::text)),
            coalesce(nullif(v_order->>'updatedAt','')::timestamptz,v_now),
            nullif(v_order->>'employeeName',''),v_item->>'productId',coalesce(v_item->>'name','Article'),
            greatest(coalesce(nullif(v_item->>'quantity','')::numeric,0),0),round(v_amount*100)::bigint,
            'Remise explicite',jsonb_build_object('order_id',v_order->>'id','table_name',v_order->>'tableName')
          ) on conflict (restaurant_id,source_event_id) do nothing;
        end if;
        if lower(coalesce(v_item->>'offered','false')) in ('true','1','yes') or lower(coalesce(v_item->>'isOffered','false')) in ('true','1','yes') then
          insert into public.restaurant_analytics_events(
            restaurant_id,event_type,source_event_id,happened_at,employee_name,product_id,product_name,
            quantity,amount_cents,reason,metadata
          ) values (
            new.restaurant_id,'offer',
            'offer:'||coalesce(v_order->>'id','')||':'||coalesce(v_item->>'productId',md5(v_item::text)),
            coalesce(nullif(v_order->>'updatedAt','')::timestamptz,v_now),
            nullif(v_order->>'employeeName',''),v_item->>'productId',coalesce(v_item->>'name','Article'),
            greatest(coalesce(nullif(v_item->>'quantity','')::numeric,0),0),
            round(greatest(coalesce(nullif(v_item->>'quantity','')::numeric,0),0)*greatest(coalesce(nullif(v_item->>'price','')::numeric,0),0)*100)::bigint,
            'Article offert',jsonb_build_object('order_id',v_order->>'id','table_name',v_order->>'tableName')
          ) on conflict (restaurant_id,source_event_id) do nothing;
        end if;
      end loop;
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
drop trigger if exists restaurant_app_state_analytics_events on public.restaurant_app_state;
create trigger restaurant_app_state_analytics_events
after insert or update of payload on public.restaurant_app_state
for each row execute function public.atlas_analytics_capture_state_events();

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
  if p_report_id in ('product_sales_summary','product_sales_employee','options_sales_summary','options_sales_employee','production_time') then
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
revoke all on function public.atlas_analytics_get_extended_report(uuid,text,timestamptz,timestamptz,integer) from public,anon;
grant execute on function public.atlas_analytics_get_extended_report(uuid,text,timestamptz,timestamptz,integer) to authenticated;
