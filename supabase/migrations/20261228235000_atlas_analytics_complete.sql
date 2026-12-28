-- ATLAS Analytics completion: normalized cash, tax snapshots, report filters and saved reports.
-- Additive migration. Existing cash-register snapshots remain the source of truth.
create table if not exists public.restaurant_analytics_payments (
  restaurant_id uuid not null references public.restaurants(id) on delete cascade,
  transaction_id text not null,
  closing_id text,
  paid_at timestamptz not null,
  table_name text,
  payment_method text not null,
  amount_cents bigint not null default 0 check (amount_cents >= 0),
  tip_cents bigint not null default 0 check (tip_cents >= 0 and tip_cents <= amount_cents),
  source text not null default 'cash_register_snapshot',
  raw_transaction jsonb not null default '{}'::jsonb,
  imported_at timestamptz not null default now(),
  primary key (restaurant_id, transaction_id)
);
create index if not exists restaurant_analytics_payments_date_idx
  on public.restaurant_analytics_payments (restaurant_id, paid_at desc);
create index if not exists restaurant_analytics_payments_method_idx
  on public.restaurant_analytics_payments (restaurant_id, payment_method, paid_at desc);
alter table public.restaurant_analytics_payments enable row level security;
grant select, insert, update on public.restaurant_analytics_payments to authenticated;
create policy "analytics payments read permitted"
on public.restaurant_analytics_payments for select to authenticated
using (private.has_analytics_permission(restaurant_id,'analytics.cash'));
create policy "analytics payments insert permitted"
on public.restaurant_analytics_payments for insert to authenticated
with check (private.has_analytics_permission(restaurant_id,'analytics.cash'));
create policy "analytics payments update permitted"
on public.restaurant_analytics_payments for update to authenticated
using (private.has_analytics_permission(restaurant_id,'analytics.cash'))
with check (private.has_analytics_permission(restaurant_id,'analytics.cash'));

alter table public.service_order_items
  add column if not exists vat_rate_snapshot numeric(7,4),
  add column if not exists vat_amount_snapshot numeric(12,2),
  add column if not exists tax_snapshot_at timestamptz,
  add column if not exists discount_amount_snapshot numeric(12,2) not null default 0;
alter table public.service_order_items
  add constraint service_order_items_vat_rate_snapshot_check
  check (vat_rate_snapshot is null or (vat_rate_snapshot >= 0 and vat_rate_snapshot <= 100));
alter table public.service_order_items
  add constraint service_order_items_vat_amount_snapshot_check
  check (vat_amount_snapshot is null or vat_amount_snapshot >= 0);

create table if not exists public.restaurant_analytics_custom_reports (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references public.restaurants(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (length(trim(name)) between 2 and 80),
  definition jsonb not null default '{}'::jsonb check (jsonb_typeof(definition)='object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists restaurant_analytics_custom_reports_owner_idx
  on public.restaurant_analytics_custom_reports (restaurant_id,user_id,updated_at desc);
alter table public.restaurant_analytics_custom_reports enable row level security;
grant select,insert,update,delete on public.restaurant_analytics_custom_reports to authenticated;
create policy "analytics custom reports scoped read"
on public.restaurant_analytics_custom_reports for select to authenticated
using (user_id=(select auth.uid()) and private.has_analytics_permission(restaurant_id,'analytics.custom_reports'));
create policy "analytics custom reports scoped insert"
on public.restaurant_analytics_custom_reports for insert to authenticated
with check (user_id=(select auth.uid()) and private.has_analytics_permission(restaurant_id,'analytics.custom_reports'));
create policy "analytics custom reports scoped update"
on public.restaurant_analytics_custom_reports for update to authenticated
using (user_id=(select auth.uid()) and private.has_analytics_permission(restaurant_id,'analytics.custom_reports'))
with check (user_id=(select auth.uid()) and private.has_analytics_permission(restaurant_id,'analytics.custom_reports'));
create policy "analytics custom reports scoped delete"
on public.restaurant_analytics_custom_reports for delete to authenticated
using (user_id=(select auth.uid()) and private.has_analytics_permission(restaurant_id,'analytics.custom_reports'));

create or replace function public.atlas_analytics_sync_cash_snapshot(p_restaurant_id uuid)
returns integer language plpgsql security invoker set search_path = '' as $$
declare v_count integer := 0;
begin
  if (select auth.uid()) is null
     or not private.has_analytics_permission(p_restaurant_id,'analytics.cash') then
    raise exception 'Accès caisse Analytics refusé.' using errcode='42501';
  end if;
  with cash as (
    select payload->'cashRegister' as register
    from public.restaurant_app_state
    where restaurant_id=p_restaurant_id
  ), closures as (
    select c.value as closing
    from cash, lateral jsonb_array_elements(coalesce(cash.register->'closings','[]'::jsonb)) c(value)
  ), transactions as (
    select closing->>'id' as closing_id, t.value as tx from closures,
      lateral jsonb_array_elements(coalesce(closing->'transactions','[]'::jsonb)) t(value)
    union all
    select coalesce(register->'currentCycle'->>'id','cycle-open') as closing_id, t.value as tx
    from cash, lateral jsonb_array_elements(coalesce(register->'currentCycle'->'transactions','[]'::jsonb)) t(value)
  ), normalized as (
    select
      nullif(tx->>'id','') as transaction_id,
      closing_id,
      case when coalesce(tx->>'createdAt','') ~ '^\\d{4}-\\d{2}-\\d{2}T' then (tx->>'createdAt')::timestamptz else now() end as paid_at,
      nullif(tx->>'tableName','') as table_name,
      coalesce(nullif(tx->>'method',''),'unknown') as payment_method,
      case when coalesce(tx->>'amountCents','') ~ '^\\d+$' then (tx->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(tx->>'tipCents','') ~ '^\\d+$' then (tx->>'tipCents')::bigint else 0 end as tip_cents,
      tx as raw_transaction
    from transactions
  )
  insert into public.restaurant_analytics_payments
    (restaurant_id,transaction_id,closing_id,paid_at,table_name,payment_method,amount_cents,tip_cents,raw_transaction,imported_at)
  select p_restaurant_id,transaction_id,closing_id,paid_at,table_name,payment_method,
    amount_cents,least(tip_cents,amount_cents),raw_transaction,now()
  from normalized
  where transaction_id is not null and amount_cents >= 0
  on conflict (restaurant_id,transaction_id) do update set
    closing_id=excluded.closing_id, paid_at=excluded.paid_at, table_name=excluded.table_name,
    payment_method=excluded.payment_method, amount_cents=excluded.amount_cents,
    tip_cents=excluded.tip_cents, raw_transaction=excluded.raw_transaction, imported_at=now();
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;
revoke all on function public.atlas_analytics_sync_cash_snapshot(uuid) from public,anon;
grant execute on function public.atlas_analytics_sync_cash_snapshot(uuid) to authenticated;

create or replace function public.atlas_analytics_get_cash_report(
  p_restaurant_id uuid,p_period_start timestamptz,p_period_end timestamptz
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare v_result jsonb;
begin
  if (select auth.uid()) is null or not private.has_analytics_permission(p_restaurant_id,'analytics.cash') then
    raise exception 'Accès aux encaissements refusé.' using errcode='42501';
  end if;
  if p_period_start is null or p_period_end is null or p_period_end<=p_period_start
     or p_period_end-p_period_start>interval '731 days' then
    raise exception 'Période invalide.' using errcode='22023';
  end if;
  select jsonb_build_object(
    'payment_count',count(*),
    'gross_collected_cents',coalesce(sum(amount_cents),0),
    'tips_cents',coalesce(sum(tip_cents),0),
    'net_sales_cents',coalesce(sum(amount_cents-tip_cents),0),
    'by_method',coalesce((select jsonb_agg(to_jsonb(x) order by x.amount_cents desc) from (
      select payment_method,count(*) as payment_count,sum(amount_cents) as amount_cents,
        sum(tip_cents) as tips_cents,sum(amount_cents-tip_cents) as net_sales_cents
      from public.restaurant_analytics_payments
      where restaurant_id=p_restaurant_id and paid_at>=p_period_start and paid_at<p_period_end
      group by payment_method
    ) x),'[]'::jsonb),
    'rows',coalesce((select jsonb_agg(to_jsonb(y) order by y.paid_at desc) from (
      select transaction_id,paid_at,table_name,payment_method,amount_cents,tip_cents,
        amount_cents-tip_cents as net_sales_cents
      from public.restaurant_analytics_payments
      where restaurant_id=p_restaurant_id and paid_at>=p_period_start and paid_at<p_period_end
      order by paid_at desc limit 500
    ) y),'[]'::jsonb),
    'amount_semantics','cash_register_transactions_amount_minus_explicit_tip'
  ) into v_result
  from public.restaurant_analytics_payments
  where restaurant_id=p_restaurant_id and paid_at>=p_period_start and paid_at<p_period_end;
  return coalesce(v_result,'{}'::jsonb);
end;
$$;
revoke all on function public.atlas_analytics_get_cash_report(uuid,timestamptz,timestamptz) from public,anon;
grant execute on function public.atlas_analytics_get_cash_report(uuid,timestamptz,timestamptz) to authenticated;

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
  select jsonb_build_object(
    'known_lines',count(*) filter (where i.vat_rate_snapshot is not null),
    'unknown_lines',count(*) filter (where i.vat_rate_snapshot is null),
    'rows',coalesce(jsonb_agg(to_jsonb(x) order by x.vat_rate_snapshot),'[]'::jsonb)
  ) into v_result
  from (
    select i.vat_rate_snapshot,
      sum(i.quantity*i.unit_price-i.discount_amount_snapshot) as amount_including_tax,
      sum(coalesce(i.vat_amount_snapshot,
        case when i.vat_rate_snapshot is not null then
          (i.quantity*i.unit_price-i.discount_amount_snapshot) * i.vat_rate_snapshot/(100+i.vat_rate_snapshot)
        else null end)) as vat_amount,
      count(*) as line_count
    from public.service_order_items i join public.service_orders so
      on so.id=i.order_id and so.restaurant_id=i.restaurant_id
    where i.restaurant_id=p_restaurant_id and coalesce(so.sent_at,so.created_at)>=p_period_start
      and coalesce(so.sent_at,so.created_at)<p_period_end
      and lower(coalesce(so.status,'')) not in ('cancelled','canceled','annule','annulee','void','deleted')
    group by i.vat_rate_snapshot
  ) x;
  return coalesce(v_result,'{}'::jsonb);
end;
$$;
revoke all on function public.atlas_analytics_get_tax_report(uuid,timestamptz,timestamptz) from public,anon;
grant execute on function public.atlas_analytics_get_tax_report(uuid,timestamptz,timestamptz) to authenticated;

create or replace function public.atlas_analytics_get_filtered_report(
  p_restaurant_id uuid,p_report_id text,p_period_start timestamptz,p_period_end timestamptz,
  p_limit integer default 50,p_employee_id uuid default null,p_product_id uuid default null,p_service text default null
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
      and (p_employee_id is null or so.server_user_id=p_employee_id)
      and (p_product_id is null or i.product_id=p_product_id)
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
        and (p_employee_id is null or so.server_user_id=p_employee_id) and (p_product_id is null or i.product_id=p_product_id)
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
        and (p_employee_id is null or so.server_user_id=p_employee_id) and (p_product_id is null or i.product_id=p_product_id)
        and (p_service is null or case when extract(hour from (coalesce(so.sent_at,so.created_at) at time zone v_timezone)) between 10 and 14 then 'midi'
          when extract(hour from (coalesce(so.sent_at,so.created_at) at time zone v_timezone)) between 17 and 23 then 'soir' else 'autre' end=p_service)
      group by i.product_id,i.name_snapshot,i.category_name_snapshot order by 5 desc limit v_limit
    ) x;

  elsif p_report_id='employee_sales' then
    select jsonb_build_object('report_id',p_report_id,'period_start',p_period_start,'period_end',p_period_end,
      'rows',coalesce(jsonb_agg(to_jsonb(x) order by x.ordered_items_amount desc),'[]'::jsonb),'amount_semantics','ordered_items_not_cash_received')
    into v_result from (
      select so.server_user_id,coalesce(so.server_name_snapshot,'Non attribué') as employee_name,
        count(distinct so.id) as orders_count,coalesce(sum(i.quantity*i.unit_price),0) as ordered_items_amount
      from public.service_orders so left join public.service_order_items i on i.order_id=so.id and i.restaurant_id=so.restaurant_id
      where so.restaurant_id=p_restaurant_id and coalesce(so.sent_at,so.created_at)>=p_period_start and coalesce(so.sent_at,so.created_at)<p_period_end
        and lower(coalesce(so.status,'')) not in ('cancelled','canceled','annule','annulee','void','deleted')
        and (p_employee_id is null or so.server_user_id=p_employee_id) and (p_product_id is null or i.product_id=p_product_id)
        and (p_service is null or case when extract(hour from (coalesce(so.sent_at,so.created_at) at time zone v_timezone)) between 10 and 14 then 'midi'
          when extract(hour from (coalesce(so.sent_at,so.created_at) at time zone v_timezone)) between 17 and 23 then 'soir' else 'autre' end=p_service)
      group by so.server_user_id,so.server_name_snapshot order by 4 desc limit v_limit
    ) x;

  elsif p_report_id='stock_movements' then
    select jsonb_build_object('report_id',p_report_id,'period_start',p_period_start,'period_end',p_period_end,
      'rows',coalesce(jsonb_agg(to_jsonb(x) order by x.movement_count desc),'[]'::jsonb))
    into v_result from (
      select coalesce(sp.name,'Produit supprimé') as product_name,coalesce(sm.reason,'Non précisé') as reason,
        count(*) as movement_count,sum(sm.quantity_change) as net_quantity_change
      from public.stock_movements sm left join public.stock_products sp on sp.id=sm.product_id and sp.restaurant_id=sm.restaurant_id
      where sm.restaurant_id=p_restaurant_id and sm.created_at>=p_period_start and sm.created_at<p_period_end
        and (p_product_id is null or sm.product_id=p_product_id)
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
revoke all on function public.atlas_analytics_get_filtered_report(uuid,text,timestamptz,timestamptz,integer,uuid,uuid,text) from public,anon;
grant execute on function public.atlas_analytics_get_filtered_report(uuid,text,timestamptz,timestamptz,integer,uuid,uuid,text) to authenticated;
