
create table if not exists public.restaurant_analytics_preferences (
  restaurant_id uuid not null references public.restaurants(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  hidden_reports text[] not null default '{}'::text[],
  favorite_reports text[] not null default '{}'::text[],
  report_order text[] not null default '{}'::text[],
  updated_at timestamptz not null default now(),
  primary key (restaurant_id, user_id)
);

create table if not exists public.restaurant_user_permissions (
  restaurant_id uuid not null references public.restaurants(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  permissions text[] not null default '{}'::text[],
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (restaurant_id, user_id),
  constraint restaurant_user_permissions_no_blank check (
    array_position(permissions, '') is null
  )
);

create table if not exists public.restaurant_analytics_settings (
  restaurant_id uuid primary key references public.restaurants(id) on delete cascade,
  settings jsonb not null default '{}'::jsonb,
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now(),
  constraint restaurant_analytics_settings_object check (jsonb_typeof(settings) = 'object')
);

create table if not exists public.restaurant_analytics_audit (
  id bigint generated always as identity primary key,
  restaurant_id uuid not null references public.restaurants(id) on delete cascade,
  user_id uuid references auth.users(id) on delete set null,
  event_type text not null check (event_type in ('report_view','report_export')),
  report_id text not null,
  period_start timestamptz,
  period_end timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists restaurant_analytics_audit_restaurant_created_idx
  on public.restaurant_analytics_audit (restaurant_id, created_at desc);
create index if not exists restaurant_user_permissions_user_idx
  on public.restaurant_user_permissions (restaurant_id, user_id);

alter table public.restaurant_analytics_preferences enable row level security;
alter table public.restaurant_user_permissions enable row level security;
alter table public.restaurant_analytics_settings enable row level security;
alter table public.restaurant_analytics_audit enable row level security;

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
        or exists (
          select 1
          from public.restaurant_user_permissions up
          where up.restaurant_id = p_restaurant_id
            and up.user_id = (select auth.uid())
            and p_permission = any(up.permissions)
        )
      )
  );
$$;

revoke all on function private.has_analytics_permission(uuid,text) from public, anon;
grant usage on schema private to authenticated;
grant execute on function private.has_analytics_permission(uuid,text) to authenticated;

create policy "analytics preferences read own"
on public.restaurant_analytics_preferences for select to authenticated
using (user_id = (select auth.uid()) and private.has_analytics_permission(restaurant_id,'analytics.access'));

create policy "analytics preferences insert own"
on public.restaurant_analytics_preferences for insert to authenticated
with check (user_id = (select auth.uid()) and private.has_analytics_permission(restaurant_id,'analytics.access'));

create policy "analytics preferences update own"
on public.restaurant_analytics_preferences for update to authenticated
using (user_id = (select auth.uid()) and private.has_analytics_permission(restaurant_id,'analytics.access'))
with check (user_id = (select auth.uid()) and private.has_analytics_permission(restaurant_id,'analytics.access'));

create policy "analytics permissions owner managed"
on public.restaurant_user_permissions for all to authenticated
using (private.has_analytics_permission(restaurant_id,'analytics.permissions.manage'))
with check (private.has_analytics_permission(restaurant_id,'analytics.permissions.manage'));

create policy "analytics settings owner managed"
on public.restaurant_analytics_settings for all to authenticated
using (private.has_restaurant_role(restaurant_id, array['owner','manager']::text[]))
with check (private.has_restaurant_role(restaurant_id, array['owner','manager']::text[]));

create policy "analytics audit owner read"
on public.restaurant_analytics_audit for select to authenticated
using (private.has_restaurant_role(restaurant_id, array['owner']::text[]));

grant select, insert, update, delete on public.restaurant_analytics_preferences to authenticated;
grant select, insert, update, delete on public.restaurant_user_permissions to authenticated;
grant select, insert, update, delete on public.restaurant_analytics_settings to authenticated;
grant select on public.restaurant_analytics_audit to authenticated;
grant usage, select on sequence public.restaurant_analytics_audit_id_seq to service_role;
grant insert on public.restaurant_analytics_audit to service_role;

create or replace function public.atlas_analytics_get_report(
  p_restaurant_id uuid,
  p_report_id text,
  p_period_start timestamptz,
  p_period_end timestamptz,
  p_limit integer default 20
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_permission text;
  v_timezone text;
  v_result jsonb;
  v_limit integer := greatest(1, least(coalesce(p_limit,20),100));
begin
  if (select auth.uid()) is null then
    raise exception 'Authentification requise.' using errcode = '42501';
  end if;
  if p_restaurant_id is null or p_period_start is null or p_period_end is null
     or p_period_end <= p_period_start
     or p_period_end - p_period_start > interval '731 days' then
    raise exception 'Période ou restaurant invalide.' using errcode = '22023';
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
  if v_permission is null then
    raise exception 'Rapport inconnu.' using errcode = '22023';
  end if;
  if not private.has_analytics_permission(p_restaurant_id,'analytics.access')
     or not private.has_analytics_permission(p_restaurant_id,v_permission) then
    raise exception 'Accès refusé à ce rapport.' using errcode = '42501';
  end if;

  select r.timezone into v_timezone
  from public.restaurants r
  where r.id = p_restaurant_id;
  if v_timezone is null then
    raise exception 'Restaurant introuvable.' using errcode = '22023';
  end if;

  if p_report_id = 'overview' then
    select jsonb_build_object(
      'report_id', p_report_id,
      'period_start', p_period_start,
      'period_end', p_period_end,
      'orders_count', count(distinct so.id),
      'ordered_items_amount', coalesce(sum(i.quantity * i.unit_price),0),
      'items_count', coalesce(sum(i.quantity),0),
      'employees_count', count(distinct so.server_user_id),
      'currency', (select currency from public.restaurants where id=p_restaurant_id),
      'amount_semantics', 'ordered_items_not_cash_received'
    )
    into v_result
    from public.service_orders so
    left join public.service_order_items i
      on i.order_id=so.id and i.restaurant_id=so.restaurant_id
    where so.restaurant_id=p_restaurant_id
      and coalesce(so.sent_at,so.created_at) >= p_period_start
      and coalesce(so.sent_at,so.created_at) < p_period_end
      and lower(coalesce(so.status,'')) not in ('cancelled','canceled','annule','annulee','void','deleted');

  elsif p_report_id = 'orders_trend' then
    select jsonb_build_object(
      'report_id', p_report_id,
      'period_start', p_period_start,
      'period_end', p_period_end,
      'rows', coalesce(jsonb_agg(to_jsonb(x) order by x.day), '[]'::jsonb),
      'amount_semantics', 'ordered_items_not_cash_received'
    )
    into v_result
    from (
      select (coalesce(so.sent_at,so.created_at) at time zone v_timezone)::date as day,
        count(distinct so.id) as orders_count,
        coalesce(sum(i.quantity*i.unit_price),0) as ordered_items_amount
      from public.service_orders so
      left join public.service_order_items i
        on i.order_id=so.id and i.restaurant_id=so.restaurant_id
      where so.restaurant_id=p_restaurant_id
        and coalesce(so.sent_at,so.created_at) >= p_period_start
        and coalesce(so.sent_at,so.created_at) < p_period_end
        and lower(coalesce(so.status,'')) not in ('cancelled','canceled','annule','annulee','void','deleted')
      group by 1
      order by 1
    ) x;

  elsif p_report_id = 'products' then
    select jsonb_build_object(
      'report_id', p_report_id,
      'period_start', p_period_start,
      'period_end', p_period_end,
      'rows', coalesce(jsonb_agg(to_jsonb(x) order by x.ordered_items_amount desc), '[]'::jsonb),
      'amount_semantics', 'ordered_items_not_cash_received'
    )
    into v_result
    from (
      select coalesce(i.name_snapshot,'Article sans nom') as product_name,
        coalesce(i.category_name_snapshot,'Sans catégorie') as category_name,
        sum(i.quantity) as quantity,
        sum(i.quantity*i.unit_price) as ordered_items_amount
      from public.service_order_items i
      join public.service_orders so
        on so.id=i.order_id and so.restaurant_id=i.restaurant_id
      where i.restaurant_id=p_restaurant_id
        and coalesce(so.sent_at,so.created_at) >= p_period_start
        and coalesce(so.sent_at,so.created_at) < p_period_end
        and lower(coalesce(so.status,'')) not in ('cancelled','canceled','annule','annulee','void','deleted')
      group by 1,2
      order by 4 desc
      limit v_limit
    ) x;

  elsif p_report_id = 'employee_sales' then
    select jsonb_build_object(
      'report_id', p_report_id,
      'period_start', p_period_start,
      'period_end', p_period_end,
      'rows', coalesce(jsonb_agg(to_jsonb(x) order by x.ordered_items_amount desc), '[]'::jsonb),
      'amount_semantics', 'ordered_items_not_cash_received'
    )
    into v_result
    from (
      select coalesce(so.server_name_snapshot,'Non attribué') as employee_name,
        count(distinct so.id) as orders_count,
        coalesce(sum(i.quantity*i.unit_price),0) as ordered_items_amount
      from public.service_orders so
      left join public.service_order_items i
        on i.order_id=so.id and i.restaurant_id=so.restaurant_id
      where so.restaurant_id=p_restaurant_id
        and coalesce(so.sent_at,so.created_at) >= p_period_start
        and coalesce(so.sent_at,so.created_at) < p_period_end
        and lower(coalesce(so.status,'')) not in ('cancelled','canceled','annule','annulee','void','deleted')
      group by 1
      order by 3 desc
      limit v_limit
    ) x;

  elsif p_report_id = 'stock_movements' then
    select jsonb_build_object(
      'report_id', p_report_id,
      'period_start', p_period_start,
      'period_end', p_period_end,
      'rows', coalesce(jsonb_agg(to_jsonb(x) order by x.movement_count desc), '[]'::jsonb)
    )
    into v_result
    from (
      select coalesce(sp.name,'Produit supprimé') as product_name,
        coalesce(sm.reason,'Non précisé') as reason,
        count(*) as movement_count,
        sum(sm.quantity_change) as net_quantity_change
      from public.stock_movements sm
      left join public.stock_products sp
        on sp.id=sm.product_id and sp.restaurant_id=sm.restaurant_id
      where sm.restaurant_id=p_restaurant_id
        and sm.created_at >= p_period_start
        and sm.created_at < p_period_end
      group by 1,2
      order by 3 desc
      limit v_limit
    ) x;

  elsif p_report_id = 'reservations' then
    select jsonb_build_object(
      'report_id', p_report_id,
      'period_start', p_period_start,
      'period_end', p_period_end,
      'reservations_count', count(*),
      'guests_count', coalesce(sum(r.guests),0),
      'rows', coalesce(jsonb_agg(to_jsonb(x) order by x.booking_day), '[]'::jsonb)
    )
    into v_result
    from (
      select (r.booking_at at time zone v_timezone)::date as booking_day,
        coalesce(r.status,'Non précisé') as status,
        count(*) as reservations_count,
        sum(r.guests) as guests_count
      from public.reservations r
      where r.restaurant_id=p_restaurant_id
        and r.booking_at >= p_period_start
        and r.booking_at < p_period_end
      group by 1,2
      order by 1
    ) x
    cross join public.reservations r
    where false;

    select jsonb_build_object(
      'report_id', p_report_id,
      'period_start', p_period_start,
      'period_end', p_period_end,
      'reservations_count', count(*),
      'guests_count', coalesce(sum(r.guests),0),
      'rows', coalesce((
        select jsonb_agg(to_jsonb(y) order by y.booking_day)
        from (
          select (r2.booking_at at time zone v_timezone)::date as booking_day,
            coalesce(r2.status,'Non précisé') as status,
            count(*) as reservations_count,
            sum(r2.guests) as guests_count
          from public.reservations r2
          where r2.restaurant_id=p_restaurant_id
            and r2.booking_at >= p_period_start
            and r2.booking_at < p_period_end
          group by 1,2
        ) y
      ),'[]'::jsonb)
    )
    into v_result
    from public.reservations r
    where r.restaurant_id=p_restaurant_id
      and r.booking_at >= p_period_start
      and r.booking_at < p_period_end;
  end if;

  insert into public.restaurant_analytics_audit
    (restaurant_id,user_id,event_type,report_id,period_start,period_end)
  values (p_restaurant_id,(select auth.uid()),'report_view',p_report_id,p_period_start,p_period_end);

  return coalesce(v_result,'{}'::jsonb);
end;
$$;

revoke all on function public.atlas_analytics_get_report(uuid,text,timestamptz,timestamptz,integer) from public, anon;
grant execute on function public.atlas_analytics_get_report(uuid,text,timestamptz,timestamptz,integer) to authenticated;
