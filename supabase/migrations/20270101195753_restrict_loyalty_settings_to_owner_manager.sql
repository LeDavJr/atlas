create or replace function public.atlas_loyalty_is_restaurant_member(p_restaurant_id uuid)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, auth
as $function$
  select (select auth.uid()) is not null
     and exists (
       select 1
       from public.restaurant_members m
       where m.restaurant_id = p_restaurant_id
         and m.user_id = (select auth.uid())
         and m.status = 'active'
         and m.roles && array['owner','manager']::text[]
     );
$function$;

revoke all on function public.atlas_loyalty_is_restaurant_member(uuid) from public, anon;
grant execute on function public.atlas_loyalty_is_restaurant_member(uuid) to authenticated;