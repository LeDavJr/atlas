-- Repair ATLAS loyalty access checks without changing customer data.
create or replace function public.atlas_loyalty_is_restaurant_member(p_restaurant_id uuid)
returns boolean
language sql stable security definer
set search_path = pg_catalog, public, auth
as $$
  select (select auth.uid()) is not null
     and exists (
       select 1
       from public.restaurant_members m
       where m.restaurant_id = p_restaurant_id
         and m.user_id = (select auth.uid())
         and m.status = 'active'
     );
$$;

create or replace function public.atlas_loyalty_can_manage_brand(p_brand_id uuid)
returns boolean
language sql stable security definer
set search_path = pg_catalog, public, auth
as $$
  select (select auth.uid()) is not null
     and exists (
       select 1
       from public.atlas_brand_restaurants br
       join public.restaurant_members m on m.restaurant_id = br.restaurant_id
       where br.brand_id = p_brand_id
         and m.user_id = (select auth.uid())
         and m.status = 'active'
         and 'owner' = any(m.roles)
     );
$$;

revoke all on function public.atlas_loyalty_is_restaurant_member(uuid) from public, anon;
revoke all on function public.atlas_loyalty_can_manage_brand(uuid) from public, anon;
grant execute on function public.atlas_loyalty_is_restaurant_member(uuid) to authenticated;
grant execute on function public.atlas_loyalty_can_manage_brand(uuid) to authenticated;

drop policy if exists atlas_brand_restaurants_insert on public.atlas_brand_restaurants;
create policy atlas_brand_restaurants_insert
on public.atlas_brand_restaurants
for insert to authenticated
with check (
  exists (
    select 1 from public.atlas_brands b
    where b.id = atlas_brand_restaurants.brand_id
      and b.created_by = (select auth.uid())
  )
  and exists (
    select 1 from public.restaurant_members m
    where m.restaurant_id = atlas_brand_restaurants.restaurant_id
      and m.user_id = (select auth.uid())
      and m.status = 'active'
      and 'owner' = any(m.roles)
  )
);

-- Keep the loyalty customer API available only to signed-in, authorized brand owners.
drop policy if exists atlas_loyalty_customers_insert on public.atlas_loyalty_customers;
create policy atlas_loyalty_customers_insert
on public.atlas_loyalty_customers
for insert to authenticated
with check (public.atlas_loyalty_can_manage_brand(brand_id));

drop policy if exists atlas_loyalty_customers_select on public.atlas_loyalty_customers;
create policy atlas_loyalty_customers_select
on public.atlas_loyalty_customers
for select to authenticated
using (public.atlas_loyalty_can_manage_brand(brand_id));

drop policy if exists atlas_loyalty_customers_update on public.atlas_loyalty_customers;
create policy atlas_loyalty_customers_update
on public.atlas_loyalty_customers
for update to authenticated
using (public.atlas_loyalty_can_manage_brand(brand_id))
with check (public.atlas_loyalty_can_manage_brand(brand_id));
