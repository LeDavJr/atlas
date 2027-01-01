drop policy if exists restaurant_settings_member_read on public.restaurant_settings;

create policy restaurant_settings_manager_read
on public.restaurant_settings
for select
to authenticated
using (private.has_restaurant_role(restaurant_id, array['owner','manager']::text[]));