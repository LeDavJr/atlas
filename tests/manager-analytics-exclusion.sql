begin;

-- A manager with explicit analytics permissions must still be denied.
select set_config('request.jwt.claim.role','authenticated',true);
select set_config('request.jwt.claim.sub','93000000-0000-0000-0000-000000000002',true);
set role authenticated;
do $$
begin
  if private.has_analytics_permission('93000000-0000-0000-0000-000000000009'::uuid,'analytics.access') then
    raise exception 'manager must not receive analytics.access even with an explicit permission row';
  end if;
  if private.has_analytics_permission('93000000-0000-0000-0000-000000000009'::uuid,'analytics.cash') then
    raise exception 'manager must not receive analytics.cash even with an explicit permission row';
  end if;
  if private.has_analytics_permission('93000000-0000-0000-0000-000000000009'::uuid,'analytics.permissions.manage') then
    raise exception 'manager must never manage Analytics permissions';
  end if;
end;
$$;

-- The owner keeps unconditional access.
select set_config('request.jwt.claim.sub','93000000-0000-0000-0000-000000000001',true);
do $$
begin
  if not private.has_analytics_permission('93000000-0000-0000-0000-000000000009'::uuid,'analytics.access') then
    raise exception 'owner should retain analytics access';
  end if;
  if not private.has_analytics_permission('93000000-0000-0000-0000-000000000009'::uuid,'analytics.permissions.manage') then
    raise exception 'owner should retain Analytics permission management';
  end if;
end;
$$;

-- A non-manager employee with an explicit grant still has scoped access.
select set_config('request.jwt.claim.sub','93000000-0000-0000-0000-000000000003',true);
do $$
begin
  if not private.has_analytics_permission('93000000-0000-0000-0000-000000000009'::uuid,'analytics.access') then
    raise exception 'explicit analytics access for a non-manager employee should remain available';
  end if;
  if private.has_analytics_permission('93000000-0000-0000-0000-000000000009'::uuid,'analytics.permissions.manage') then
    raise exception 'non-owner employee must not manage Analytics permissions';
  end if;
end;
$$;

-- Managers cannot read Analytics settings directly, even with their own grants.
select set_config('request.jwt.claim.sub','93000000-0000-0000-0000-000000000002',true);
do $$
begin
  if (select count(*) from public.restaurant_analytics_settings
      where restaurant_id='93000000-0000-0000-0000-000000000009'::uuid) <> 0 then
    raise exception 'manager must not read Analytics settings';
  end if;
end;
$$;

select set_config('request.jwt.claim.sub','93000000-0000-0000-0000-000000000001',true);
do $$
begin
  if (select count(*) from public.restaurant_analytics_settings
      where restaurant_id='93000000-0000-0000-0000-000000000009'::uuid) <> 1 then
    raise exception 'owner should retain access to Analytics settings';
  end if;
end;
$$;

reset role;
rollback;
