-- Consolidate Analytics RLS policies without broadening access.
drop policy if exists "analytics exports audit own" on public.restaurant_analytics_audit;
drop policy if exists "analytics report views audit own" on public.restaurant_analytics_audit;
create policy "analytics audit insert authorized event"
on public.restaurant_analytics_audit for insert to authenticated
with check (
  user_id = (select auth.uid())
  and (
    (event_type='report_view' and private.has_analytics_permission(restaurant_id,'analytics.access'))
    or (event_type='report_export' and private.has_analytics_permission(restaurant_id,'analytics.export'))
  )
);

drop policy if exists "analytics permissions owner managed" on public.restaurant_user_permissions;
drop policy if exists "analytics permissions read own" on public.restaurant_user_permissions;
create policy "analytics permissions read scoped"
on public.restaurant_user_permissions for select to authenticated
using (user_id = (select auth.uid()) or private.has_analytics_permission(restaurant_id,'analytics.permissions.manage'));
create policy "analytics permissions insert owner"
on public.restaurant_user_permissions for insert to authenticated
with check (private.has_analytics_permission(restaurant_id,'analytics.permissions.manage'));
create policy "analytics permissions update owner"
on public.restaurant_user_permissions for update to authenticated
using (private.has_analytics_permission(restaurant_id,'analytics.permissions.manage'))
with check (private.has_analytics_permission(restaurant_id,'analytics.permissions.manage'));
create policy "analytics permissions delete owner"
on public.restaurant_user_permissions for delete to authenticated
using (private.has_analytics_permission(restaurant_id,'analytics.permissions.manage'));
