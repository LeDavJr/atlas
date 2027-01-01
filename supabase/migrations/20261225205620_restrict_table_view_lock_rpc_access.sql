REVOKE ALL ON FUNCTION public.claim_restaurant_table_view_lock(uuid, text, text, text, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.claim_restaurant_table_view_lock(uuid, text, text, text, integer) FROM anon;
GRANT EXECUTE ON FUNCTION public.claim_restaurant_table_view_lock(uuid, text, text, text, integer) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.release_restaurant_table_view_lock(uuid, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.release_restaurant_table_view_lock(uuid, text, text) FROM anon;
GRANT EXECUTE ON FUNCTION public.release_restaurant_table_view_lock(uuid, text, text) TO authenticated, service_role;