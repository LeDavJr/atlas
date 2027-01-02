-- Keep the private AI-key storage table protected by PostgreSQL RLS.
-- Direct table privileges remain revoked from public, anon and authenticated;
-- service_role retains its existing access and bypasses RLS by default.
alter table private.atlas_restaurant_ai_keys enable row level security;
