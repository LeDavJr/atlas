revoke all on function private.atlas_try_bigint(text) from public,anon;
revoke all on function private.atlas_try_timestamptz(text) from public,anon;
grant execute on function private.atlas_try_bigint(text) to authenticated;
grant execute on function private.atlas_try_timestamptz(text) to authenticated;