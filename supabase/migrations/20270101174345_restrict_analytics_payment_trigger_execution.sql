-- This function is invoked only by its table trigger, never by client RPC.
-- Remove direct EXECUTE grants from all API roles; trigger execution remains intact.
revoke all on function public.atlas_analytics_capture_payment_events() from public, anon, authenticated, service_role;
