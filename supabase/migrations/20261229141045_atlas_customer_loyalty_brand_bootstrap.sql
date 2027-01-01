
insert into public.atlas_brands(name,created_by)
select r.name, r.created_by from public.restaurants r
where not exists(select 1 from public.atlas_brand_restaurants br where br.restaurant_id=r.id)
on conflict do nothing;
insert into public.atlas_brand_restaurants(brand_id,restaurant_id)
select b.id,r.id from public.restaurants r
join public.atlas_brands b on b.created_by=r.created_by and b.name=r.name
where not exists(select 1 from public.atlas_brand_restaurants br where br.restaurant_id=r.id)
on conflict do nothing;
drop policy if exists atlas_brand_restaurants_insert on public.atlas_brand_restaurants;
create policy atlas_brand_restaurants_insert on public.atlas_brand_restaurants for insert to authenticated
with check (
 exists(select 1 from public.atlas_brands b where b.id=brand_id and b.created_by=(select auth.uid()))
 and exists(select 1 from public.restaurant_members m where m.restaurant_id=restaurant_id and m.user_id=(select auth.uid()) and m.status='active' and 'owner'=any(m.roles))
);
