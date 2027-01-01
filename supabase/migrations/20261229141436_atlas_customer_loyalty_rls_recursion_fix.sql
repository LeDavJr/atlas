create or replace function public.atlas_loyalty_is_restaurant_member(p_restaurant_id uuid)
returns boolean language sql stable security definer set search_path=''
as $$ select exists(select 1 from public.restaurant_members m where m.restaurant_id=p_restaurant_id and m.user_id=(select auth.uid()) and m.status='active') $$;
create or replace function public.atlas_loyalty_can_manage_brand(p_brand_id uuid)
returns boolean language sql stable security definer set search_path=''
as $$ select exists(select 1 from public.atlas_brand_restaurants br join public.restaurant_members m on m.restaurant_id=br.restaurant_id where br.brand_id=p_brand_id and m.user_id=(select auth.uid()) and m.status='active' and 'owner'=any(m.roles)) $$;
