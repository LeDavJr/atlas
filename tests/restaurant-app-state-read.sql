begin;

-- Fixture rows are inserted by the workflow as the database owner.
insert into public.restaurant_app_state(restaurant_id,payload,revision)
values ('93000000-0000-0000-0000-000000000009','{"private":"employee-data"}'::jsonb,1)
on conflict (restaurant_id) do update
set payload=excluded.payload,revision=excluded.revision;

select set_config('request.jwt.claim.role','authenticated',true);
set role authenticated;

-- An active owner can read the Admin state.
select set_config('request.jwt.claim.sub','93000000-0000-0000-0000-000000000001',true);
do $$
begin
  if (select count(*) from public.restaurant_app_state
      where restaurant_id='93000000-0000-0000-0000-000000000009'::uuid) <> 1 then
    raise exception 'owner must read restaurant Admin state';
  end if;
end;
$$;

-- An active manager can read the Admin state.
select set_config('request.jwt.claim.sub','93000000-0000-0000-0000-000000000002',true);
do $$
begin
  if (select count(*) from public.restaurant_app_state
      where restaurant_id='93000000-0000-0000-0000-000000000009'::uuid) <> 1 then
    raise exception 'manager must read restaurant Admin state';
  end if;
end;
$$;

-- A normal employee member must not read the global Admin payload.
select set_config('request.jwt.claim.sub','93000000-0000-0000-0000-000000000003',true);
do $$
begin
  if (select count(*) from public.restaurant_app_state
      where restaurant_id='93000000-0000-0000-0000-000000000009'::uuid) <> 0 then
    raise exception 'non-manager employee must not read restaurant Admin state';
  end if;
end;
$$;

-- An inactive owner membership must not grant access.
select set_config('request.jwt.claim.sub','93000000-0000-0000-0000-000000000005',true);
do $inactive$
begin
  if (select count(*) from public.restaurant_app_state
      where restaurant_id='93000000-0000-0000-0000-000000000009'::uuid) <> 0 then
    raise exception 'inactive owner membership must not read restaurant Admin state';
  end if;
end;
$inactive$;

-- A user with no membership must not read the row either.
select set_config('request.jwt.claim.sub','93000000-0000-0000-0000-000000000004',true);
do $$
begin
  if (select count(*) from public.restaurant_app_state
      where restaurant_id='93000000-0000-0000-0000-000000000009'::uuid) <> 0 then
    raise exception 'non-member must not read restaurant Admin state';
  end if;
end;
$$;

reset role;
rollback;
