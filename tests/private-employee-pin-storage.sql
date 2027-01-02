select set_config('request.jwt.claim.role','service_role',false);
set role service_role;

do $$
declare v_hash text; v_hashes jsonb; v_result jsonb; v_revision bigint;
begin
  v_hash := public.atlas_get_employee_pin_hash('95000000-0000-0000-0000-000000000009','invite_old_001');
  if v_hash <> repeat('a',64) then raise exception 'legacy employee PIN hash was not migrated'; end if;
  if (select payload->'employeePinConfigured'->>'invite_old_001' from public.restaurant_app_state
      where restaurant_id='95000000-0000-0000-0000-000000000009') <> 'true' then
    raise exception 'valid migrated PIN status flag missing';
  end if;
  if public.atlas_get_employee_pin_hash('95000000-0000-0000-0000-000000000009','orphan_pin_001') <> '' then
    raise exception 'orphan employee PIN hash without invitation must not be migrated';
  end if;
  if public.atlas_get_employee_pin_hash('95000000-0000-0000-0000-000000000009','invite_bad_001') <> '' then
    raise exception 'malformed employee PIN hash must not be migrated';
  end if;
  v_hashes := public.atlas_get_employee_pin_hashes('95000000-0000-0000-0000-000000000009');
  if v_hashes->>'invite_old_001' <> repeat('a',64) then raise exception 'service role cannot list private employee PIN hashes'; end if;

  v_result := public.atlas_register_employee_pin('95000000-0000-0000-0000-000000000009','invite_new_001',repeat('b',64));
  if v_result->>'saved' <> 'true' then raise exception 'new employee PIN was not registered'; end if;
  if public.atlas_get_employee_pin_hash('95000000-0000-0000-0000-000000000009','invite_new_001') <> repeat('b',64) then
    raise exception 'new employee PIN was not stored privately';
  end if;
  v_result := public.atlas_register_employee_pin('95000000-0000-0000-0000-000000000009','invite_old_001',repeat('b',64));
  if v_result->>'duplicate' <> 'true' then raise exception 'duplicate employee PIN was not rejected'; end if;

  select new_revision into v_revision
  from public.atlas_change_employee_pin('95000000-0000-0000-0000-000000000009','invite_old_001',repeat('a',64),repeat('c',64));
  if v_revision is null then raise exception 'employee PIN change did not increment revision'; end if;
  if public.atlas_get_employee_pin_hash('95000000-0000-0000-0000-000000000009','invite_old_001') <> repeat('c',64) then
    raise exception 'employee PIN change was not stored';
  end if;
  if coalesce((select payload->'employeeInvitations'->'invite_old_001'->>'pinResetAt'
      from public.restaurant_app_state where restaurant_id='95000000-0000-0000-0000-000000000009'),'') = '' then
    raise exception 'employee PIN change did not rotate the session generation';
  end if;

  v_revision := public.atlas_reset_employee_pin('95000000-0000-0000-0000-000000000009','invite_old_001','2027-01-02T10:00:00Z'::timestamptz);
  if public.atlas_get_employee_pin_hash('95000000-0000-0000-0000-000000000009','invite_old_001') <> '' then
    raise exception 'employee PIN reset did not remove the private hash';
  end if;
  if (select payload->'employeePinConfigured'->>'invite_old_001' from public.restaurant_app_state
      where restaurant_id='95000000-0000-0000-0000-000000000009') <> 'false' then
    raise exception 'employee PIN reset did not clear the public configured flag';
  end if;
end;
$$;
reset role;

do $$
declare v_payload jsonb;
begin
  select payload into v_payload from public.restaurant_app_state
  where restaurant_id='95000000-0000-0000-0000-000000000009';
  if v_payload ? 'employeePinHashes' then raise exception 'legacy employee PIN hashes remain in public payload'; end if;
  if v_payload->>'preservedField' <> 'keep-me' then raise exception 'unrelated app state was not preserved'; end if;
  if v_payload->'employeePinConfigured'->>'invite_old_001' <> 'false' then raise exception 'PIN reset did not preserve the cleared configured flag'; end if;
  if v_payload->'employeePinConfigured' ? 'invite_bad_001' then raise exception 'malformed PIN hash must not produce a configured flag'; end if;
  if v_payload->'employeePinConfigured' ? 'stale_invite_001' then raise exception 'stale PIN flags without a valid migrated hash must be removed'; end if;
  if v_payload->'employeePinConfigured' ? 'orphan_pin_001' then raise exception 'orphan PIN must not produce a configured flag'; end if;
  if has_table_privilege('authenticated','private.atlas_employee_pin_secrets','SELECT') then
    raise exception 'authenticated role can read private employee PIN hashes';
  end if;
  if has_function_privilege('authenticated','public.atlas_get_employee_pin_hash(uuid,text)','EXECUTE')
     or has_function_privilege('authenticated','public.atlas_get_employee_pin_hashes(uuid)','EXECUTE')
     or has_function_privilege('authenticated','public.atlas_register_employee_pin(uuid,text,text)','EXECUTE')
     or has_function_privilege('authenticated','public.atlas_change_employee_pin(uuid,text,text,text)','EXECUTE')
     or has_function_privilege('authenticated','public.atlas_reset_employee_pin(uuid,text,timestamptz)','EXECUTE') then
    raise exception 'authenticated role can execute a private employee PIN RPC';
  end if;
end;
$$;

select set_config('request.jwt.claim.role','authenticated',false);
set role authenticated;
do $$
begin
  perform public.atlas_get_employee_pin_hash('95000000-0000-0000-0000-000000000009','invite_new_001');
  raise exception 'authenticated role must not retrieve private employee PIN hash';
exception when insufficient_privilege then null;
end;
$$;
reset role;

-- Removing an invitation through normal Admin state sync must prune its private PIN.
update public.restaurant_app_state
set payload=jsonb_set(payload,'{employeeInvitations}',(payload->'employeeInvitations')-'invite_new_001',true),
    revision=revision+1
where restaurant_id='95000000-0000-0000-0000-000000000009';

select set_config('request.jwt.claim.role','service_role',false);
set role service_role;
do $$
begin
  if public.atlas_get_employee_pin_hash('95000000-0000-0000-0000-000000000009','invite_new_001') <> '' then
    raise exception 'deleted employee invitation retained a private PIN hash';
  end if;
end;
$$;
reset role;
select 'PASS: employee PIN hashes are private, migrated, resettable and pruned on invite deletion' as result;
