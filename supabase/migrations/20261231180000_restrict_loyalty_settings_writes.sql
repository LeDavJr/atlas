-- Restrict loyalty configuration changes to active restaurant owners and managers.
-- Customer-facing loyalty operations continue to use the dedicated Edge Function.
create or replace function public.atlas_loyalty_can_manage_restaurant(p_restaurant_id uuid)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, auth
as $$
  select (select auth.uid()) is not null and exists (
    select 1
    from public.restaurant_members m
    where m.restaurant_id = p_restaurant_id
      and m.user_id = (select auth.uid())
      and m.status = 'active'
      and ('owner' = any(m.roles) or 'manager' = any(m.roles))
  );
$$;

revoke all on function public.atlas_loyalty_can_manage_restaurant(uuid) from public, anon;
grant execute on function public.atlas_loyalty_can_manage_restaurant(uuid) to authenticated;

drop policy if exists atlas_loyalty_settings_insert on public.atlas_loyalty_settings;
create policy atlas_loyalty_settings_insert
on public.atlas_loyalty_settings for insert to authenticated
with check (public.atlas_loyalty_can_manage_restaurant(restaurant_id));

drop policy if exists atlas_loyalty_settings_update on public.atlas_loyalty_settings;
create policy atlas_loyalty_settings_update
on public.atlas_loyalty_settings for update to authenticated
using (public.atlas_loyalty_can_manage_restaurant(restaurant_id))
with check (public.atlas_loyalty_can_manage_restaurant(restaurant_id));
