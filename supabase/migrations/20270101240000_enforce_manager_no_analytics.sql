-- The requested Admin "Responsable" level must never expose Analytics,
-- even if an owner previously assigned granular analytics permissions.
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
        or (
          not (rm.roles && array['manager']::text[])
          and p_permission <> 'analytics.permissions.manage'
          and exists (
            select 1
            from public.restaurant_user_permissions up
            where up.restaurant_id = p_restaurant_id
              and up.user_id = (select auth.uid())
              and p_permission = any(up.permissions)
          )
        )
      )
  );
$$;

-- Analytics configuration itself is owner-only. Managers cannot access it
-- through a direct table request even if they can open the Admin shell.
drop policy if exists "analytics settings owner managed" on public.restaurant_analytics_settings;
drop policy if exists "analytics settings owner only" on public.restaurant_analytics_settings;
create policy "analytics settings owner only"
on public.restaurant_analytics_settings
for all
to authenticated
using (private.has_restaurant_role(restaurant_id, array['owner']::text[]))
with check (private.has_restaurant_role(restaurant_id, array['owner']::text[]));
