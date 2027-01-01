
create policy "analytics permissions read own"
on public.restaurant_user_permissions for select to authenticated
using (user_id = (select auth.uid()));
