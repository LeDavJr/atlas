-- Restrict the Analytics payment snapshot to permission-checked reads.
-- The sync RPC is the only authenticated write path and performs its own
-- analytics.cash authorization check before updating the snapshot.
alter table public.restaurant_analytics_payments enable row level security;

revoke all on table public.restaurant_analytics_payments from anon, authenticated;
grant select on table public.restaurant_analytics_payments to authenticated;

drop policy if exists atlas_analytics_payments_read on public.restaurant_analytics_payments;
create policy atlas_analytics_payments_read
  on public.restaurant_analytics_payments
  for select
  to authenticated
  using (private.has_analytics_permission(restaurant_id,'analytics.cash'));

alter function public.atlas_analytics_sync_cash_snapshot(uuid) security definer;
alter function public.atlas_analytics_sync_cash_snapshot(uuid) set search_path = '';

revoke all on function public.atlas_analytics_sync_cash_snapshot(uuid) from public, anon;
grant execute on function public.atlas_analytics_sync_cash_snapshot(uuid) to authenticated;
