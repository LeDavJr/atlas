-- Analytics report and export RPCs run with caller privileges.
alter function public.atlas_analytics_get_report(uuid,text,timestamptz,timestamptz,integer) security invoker;
alter function public.atlas_analytics_log_export(uuid,text,timestamptz,timestamptz) security invoker;
grant insert on public.restaurant_analytics_audit to authenticated;
create policy "analytics report views audit own" on public.restaurant_analytics_audit for insert to authenticated
with check (user_id=(select auth.uid()) and event_type='report_view' and private.has_analytics_permission(restaurant_id,'analytics.access'));
create policy "analytics exports audit own" on public.restaurant_analytics_audit for insert to authenticated
with check (user_id=(select auth.uid()) and event_type='report_export' and private.has_analytics_permission(restaurant_id,'analytics.export'));
