-- Verify that legacy public settings are migrated into the private PIN store.
select set_config('request.jwt.claim.role','service_role',false);
set role service_role;
do $$
declare
  v_hash text;
begin
  v_hash := public.atlas_get_manager_pin_hash('00000000-0000-4000-8000-000000000001'::uuid);
  if v_hash <> repeat('a',64) then
    raise exception 'legacy Admin PIN hash was not migrated';
  end if;
  if public.atlas_set_manager_pin_hash('00000000-0000-4000-8000-000000000001'::uuid,repeat('b',64)) is not true then
    raise exception 'service role could not update private Admin PIN';
  end if;
  v_hash := public.atlas_get_manager_pin_hash('00000000-0000-4000-8000-000000000001'::uuid);
  if v_hash <> repeat('b',64) then
    raise exception 'private Admin PIN update was not persisted';
  end if;
end;
$$;
reset role;

do $$
begin
  if exists (
    select 1 from public.restaurant_settings
    where restaurant_id='00000000-0000-4000-8000-000000000001'::uuid
      and settings ? 'managerPinHash'
  ) then
    raise exception 'Admin PIN hash remains in public restaurant settings';
  end if;
  if (select settings->>'preservedSetting' from public.restaurant_settings
      where restaurant_id='00000000-0000-4000-8000-000000000001'::uuid) <> 'keep-me' then
    raise exception 'migration unexpectedly removed unrelated restaurant settings';
  end if;
  if has_table_privilege('authenticated','private.restaurant_manager_pin_secrets','SELECT') then
    raise exception 'authenticated role can read private Admin PIN table';
  end if;
  if has_table_privilege('anon','private.restaurant_manager_pin_secrets','SELECT') then
    raise exception 'anon role can read private Admin PIN table';
  end if;
end;
$$;

select set_config('request.jwt.claim.role','authenticated',false);
set role authenticated;
do $$
begin
  perform public.atlas_get_manager_pin_hash('00000000-0000-4000-8000-000000000001'::uuid);
  raise exception 'authenticated role must not retrieve private Admin PIN hash';
exception when insufficient_privilege then
  null;
end;
$$;
reset role;
select 'PASS: Admin PIN hash is migrated, private and service-role only' as result;
