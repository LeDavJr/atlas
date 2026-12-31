-- Trigger functions are invoked by PostgreSQL through their attached triggers.
-- They are not RPC endpoints and must not be directly executable by API roles.
revoke all on function public.atlas_analytics_capture_payment_events() from public, anon, authenticated;
