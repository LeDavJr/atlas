-- The global Admin payload contains employee identities, invitations,
-- schedules, time entries and operational restaurant data. PAD employees use
-- the dedicated employee-pad-sync Edge Function and do not need direct SELECT
-- access to this table. Restrict direct reads to active Admin members.
drop policy if exists "restaurant_app_state_member_read" on public.restaurant_app_state;
drop policy if exists "restaurant_app_state_admin_read" on public.restaurant_app_state;

create policy "restaurant_app_state_admin_read"
on public.restaurant_app_state
for select
to authenticated
using (
  private.has_restaurant_role(
    restaurant_id,
    array['owner','manager']::text[]
  )
);
