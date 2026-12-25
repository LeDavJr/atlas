-- Restrict table-view lock RPCs to authenticated restaurant members.
-- The functions already verify auth.uid() and active membership internally.
-- Anonymous callers cannot pass that check and must not be granted RPC execution.

REVOKE ALL ON FUNCTION public.claim_restaurant_table_view_lock(uuid, text, text, text, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.claim_restaurant_table_view_lock(uuid, text, text, text, integer) FROM anon;
GRANT EXECUTE ON FUNCTION public.claim_restaurant_table_view_lock(uuid, text, text, text, integer) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.release_restaurant_table_view_lock(uuid, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.release_restaurant_table_view_lock(uuid, text, text) FROM anon;
GRANT EXECUTE ON FUNCTION public.release_restaurant_table_view_lock(uuid, text, text) TO authenticated, service_role;
