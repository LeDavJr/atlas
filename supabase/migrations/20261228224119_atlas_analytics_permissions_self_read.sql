-- Let a signed-in restaurant member read their own Analytics grants.
-- Only owners can read or mutate other members' grants through the existing manage policy.
create policy "analytics permissions read own"
on public.restaurant_user_permissions for select to authenticated
using (user_id = (select auth.uid()));
