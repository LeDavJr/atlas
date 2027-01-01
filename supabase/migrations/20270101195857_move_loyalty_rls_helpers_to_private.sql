create or replace function private.atlas_loyalty_can_manage_brand(p_brand_id uuid)
returns boolean language sql stable security definer
set search_path = pg_catalog, public, auth
as $function$
  select (select auth.uid()) is not null
     and exists (
       select 1 from public.atlas_brand_restaurants br
       join public.restaurant_members m on m.restaurant_id = br.restaurant_id
       where br.brand_id = p_brand_id and m.user_id = (select auth.uid())
         and m.status = 'active' and 'owner' = any(m.roles)
     );
$function$;

create or replace function private.atlas_loyalty_is_restaurant_member(p_restaurant_id uuid)
returns boolean language sql stable security definer
set search_path = pg_catalog, public, auth
as $function$
  select (select auth.uid()) is not null
     and exists (
       select 1 from public.restaurant_members m
       where m.restaurant_id = p_restaurant_id and m.user_id = (select auth.uid())
         and m.status = 'active' and m.roles && array['owner','manager']::text[]
     );
$function$;

revoke all on function private.atlas_loyalty_can_manage_brand(uuid) from public, anon;
revoke all on function private.atlas_loyalty_is_restaurant_member(uuid) from public, anon;
grant execute on function private.atlas_loyalty_can_manage_brand(uuid) to authenticated;
grant execute on function private.atlas_loyalty_is_restaurant_member(uuid) to authenticated;

drop policy atlas_brand_restaurants_delete on public.atlas_brand_restaurants;
create policy atlas_brand_restaurants_delete on public.atlas_brand_restaurants
for delete to authenticated using (private.atlas_loyalty_can_manage_brand(brand_id));
drop policy atlas_brand_restaurants_select on public.atlas_brand_restaurants;
create policy atlas_brand_restaurants_select on public.atlas_brand_restaurants
for select to authenticated using (private.atlas_loyalty_can_manage_brand(brand_id) or private.atlas_loyalty_is_restaurant_member(restaurant_id));
drop policy atlas_brands_select on public.atlas_brands;
create policy atlas_brands_select on public.atlas_brands
for select to authenticated using (private.atlas_loyalty_can_manage_brand(id));
drop policy atlas_brands_update on public.atlas_brands;
create policy atlas_brands_update on public.atlas_brands
for update to authenticated using (private.atlas_loyalty_can_manage_brand(id))
with check (private.atlas_loyalty_can_manage_brand(id));

drop policy atlas_loyalty_vouchers_select on public.atlas_loyalty_birthday_vouchers;
create policy atlas_loyalty_vouchers_select on public.atlas_loyalty_birthday_vouchers
for select to authenticated using (private.atlas_loyalty_can_manage_brand(brand_id));
drop policy atlas_loyalty_customers_insert on public.atlas_loyalty_customers;
create policy atlas_loyalty_customers_insert on public.atlas_loyalty_customers
for insert to authenticated with check (private.atlas_loyalty_can_manage_brand(brand_id));
drop policy atlas_loyalty_customers_select on public.atlas_loyalty_customers;
create policy atlas_loyalty_customers_select on public.atlas_loyalty_customers
for select to authenticated using (private.atlas_loyalty_can_manage_brand(brand_id));
drop policy atlas_loyalty_customers_update on public.atlas_loyalty_customers;
create policy atlas_loyalty_customers_update on public.atlas_loyalty_customers
for update to authenticated using (private.atlas_loyalty_can_manage_brand(brand_id))
with check (private.atlas_loyalty_can_manage_brand(brand_id));
drop policy atlas_loyalty_ledger_select on public.atlas_loyalty_ledger;
create policy atlas_loyalty_ledger_select on public.atlas_loyalty_ledger
for select to authenticated using (private.atlas_loyalty_can_manage_brand(brand_id));
drop policy atlas_loyalty_rewards_select on public.atlas_loyalty_rewards;
create policy atlas_loyalty_rewards_select on public.atlas_loyalty_rewards
for select to authenticated using (private.atlas_loyalty_can_manage_brand(brand_id));
drop policy atlas_loyalty_settings_insert on public.atlas_loyalty_settings;
create policy atlas_loyalty_settings_insert on public.atlas_loyalty_settings
for insert to authenticated with check (private.atlas_loyalty_is_restaurant_member(restaurant_id));
drop policy atlas_loyalty_settings_select on public.atlas_loyalty_settings;
create policy atlas_loyalty_settings_select on public.atlas_loyalty_settings
for select to authenticated using (private.atlas_loyalty_is_restaurant_member(restaurant_id));
drop policy atlas_loyalty_settings_update on public.atlas_loyalty_settings;
create policy atlas_loyalty_settings_update on public.atlas_loyalty_settings
for update to authenticated using (private.atlas_loyalty_is_restaurant_member(restaurant_id))
with check (private.atlas_loyalty_is_restaurant_member(restaurant_id));

drop function public.atlas_loyalty_can_manage_brand(uuid);
drop function public.atlas_loyalty_is_restaurant_member(uuid);