-- Move employee PIN hashes out of the manager-readable global application payload.
create table if not exists private.atlas_employee_pin_secrets (
  restaurant_id uuid not null references public.restaurants(id) on delete cascade,
  invite_id text not null,
  pin_hash text not null check (pin_hash ~ '^[a-f0-9]{64}$'),
  updated_at timestamptz not null default now(),
  primary key (restaurant_id, invite_id)
);
create unique index if not exists atlas_employee_pin_secrets_unique_hash
  on private.atlas_employee_pin_secrets(restaurant_id, pin_hash);

revoke all on table private.atlas_employee_pin_secrets from public, anon, authenticated;
grant select, insert, update, delete on table private.atlas_employee_pin_secrets to service_role;

-- Only migrate hashes belonging to an existing invitation; discard orphaned entries.
insert into private.atlas_employee_pin_secrets(restaurant_id, invite_id, pin_hash, updated_at)
select s.restaurant_id, h.key, lower(h.value), now()
from public.restaurant_app_state s
cross join lateral jsonb_each_text(
  case when jsonb_typeof(s.payload->'employeePinHashes') = 'object'
    then s.payload->'employeePinHashes' else '{}'::jsonb end
) h
where h.value ~* '^[a-f0-9]{64}$'
  and coalesce(s.payload->'employeeInvitations', '{}'::jsonb) ? h.key
on conflict (restaurant_id, invite_id) do nothing;

update public.restaurant_app_state s
set payload = jsonb_set(
      s.payload - 'employeePinHashes',
      '{employeePinConfigured}',
      coalesce((
        select jsonb_object_agg(h.key, true)
        from jsonb_each_text(
          case when jsonb_typeof(s.payload->'employeePinHashes') = 'object'
            then s.payload->'employeePinHashes' else '{}'::jsonb end
        ) h
        where h.value ~* '^[a-f0-9]{64}
      true
    ),
    revision = revision + 1,
    updated_at = now()
where s.payload ? 'employeePinHashes';

create or replace function public.atlas_get_employee_pin_hashes(p_restaurant_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select auth.role()) <> 'service_role' then
    raise exception 'Service role required' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_object_agg(invite_id, pin_hash)
    from private.atlas_employee_pin_secrets
    where restaurant_id = p_restaurant_id
  ), '{}'::jsonb);
end;
$$;

create or replace function public.atlas_get_employee_pin_hash(p_restaurant_id uuid, p_invite_id text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare v_hash text;
begin
  if (select auth.role()) <> 'service_role' then
    raise exception 'Service role required' using errcode = '42501';
  end if;
  select pin_hash into v_hash
  from private.atlas_employee_pin_secrets
  where restaurant_id = p_restaurant_id and invite_id = p_invite_id;
  return coalesce(v_hash, '');
end;
$$;

create or replace function public.atlas_register_employee_pin(p_restaurant_id uuid, p_invite_id text, p_pin_hash text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare v_state public.restaurant_app_state%rowtype; v_existing text;
begin
  if (select auth.role()) <> 'service_role'
     or p_restaurant_id is null
     or p_invite_id !~ '^[A-Za-z0-9_-]{6,80}$'
     or p_pin_hash !~ '^[a-f0-9]{64}$' then
    raise exception 'Invalid employee PIN registration' using errcode = '42501';
  end if;
  select * into v_state from public.restaurant_app_state
  where restaurant_id = p_restaurant_id for update;
  if not found then raise exception 'RESTAURANT_STATE_NOT_FOUND'; end if;
  if not (coalesce(v_state.payload->'employeeInvitations', '{}'::jsonb) ? p_invite_id) then
    raise exception 'EMPLOYEE_INVITATION_NOT_FOUND';
  end if;
  select pin_hash into v_existing from private.atlas_employee_pin_secrets
  where restaurant_id = p_restaurant_id and invite_id = p_invite_id;
  if v_existing is not null then
    return jsonb_build_object('saved', false, 'exists', true, 'revision', v_state.revision);
  end if;
  if exists (
    select 1 from private.atlas_employee_pin_secrets
    where restaurant_id = p_restaurant_id and pin_hash = p_pin_hash
  ) then
    return jsonb_build_object('saved', false, 'duplicate', true, 'revision', v_state.revision);
  end if;
  insert into private.atlas_employee_pin_secrets(restaurant_id, invite_id, pin_hash)
  values (p_restaurant_id, p_invite_id, p_pin_hash);
  update public.restaurant_app_state
  set payload = jsonb_set(
        payload,
        '{employeePinConfigured}',
        (case when jsonb_typeof(payload->'employeePinConfigured') = 'object'
          then payload->'employeePinConfigured' else '{}'::jsonb end)
        || jsonb_build_object(p_invite_id, true),
        true
      ),
      revision = v_state.revision + 1,
      updated_at = now()
  where restaurant_id = p_restaurant_id;
  return jsonb_build_object('saved', true, 'revision', v_state.revision + 1);
end;
$$;

create or replace function public.atlas_change_employee_pin(
  p_restaurant_id uuid, p_invite_id text, p_current_hash text, p_new_hash text
) returns table(new_revision bigint)
language plpgsql
security definer
set search_path = ''
as $$
declare v_revision bigint; v_current text;
begin
  if (select auth.role()) <> 'service_role' then
    raise exception 'Service role required' using errcode = '42501';
  end if;
  select revision into v_revision
  from public.restaurant_app_state
  where restaurant_id = p_restaurant_id for update;
  if not found then raise exception 'RESTAURANT_STATE_NOT_FOUND'; end if;
  select pin_hash into v_current
  from private.atlas_employee_pin_secrets
  where restaurant_id = p_restaurant_id and invite_id = p_invite_id;
  if v_current is distinct from p_current_hash then
    raise exception 'EMPLOYEE_PIN_OLD_CODE_MISMATCH';
  end if;
  if exists (
    select 1 from private.atlas_employee_pin_secrets
    where restaurant_id = p_restaurant_id and invite_id <> p_invite_id and pin_hash = p_new_hash
  ) then
    raise exception 'EMPLOYEE_PIN_ALREADY_USED';
  end if;
  update private.atlas_employee_pin_secrets
  set pin_hash = p_new_hash, updated_at = now()
  where restaurant_id = p_restaurant_id and invite_id = p_invite_id;
  update public.restaurant_app_state
  set revision = v_revision + 1, updated_at = now()
  where restaurant_id = p_restaurant_id;
  return query select v_revision + 1;
end;
$$;

create or replace function public.atlas_reset_employee_pin(
  p_restaurant_id uuid, p_invite_id text, p_reset_at timestamptz
) returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare v_state public.restaurant_app_state%rowtype; v_invitations jsonb;
begin
  if (select auth.role()) <> 'service_role' then
    raise exception 'Service role required' using errcode = '42501';
  end if;
  select * into v_state from public.restaurant_app_state
  where restaurant_id = p_restaurant_id for update;
  if not found then raise exception 'RESTAURANT_STATE_NOT_FOUND'; end if;
  v_invitations := coalesce(v_state.payload->'employeeInvitations', '{}'::jsonb);
  if not (v_invitations ? p_invite_id) then raise exception 'EMPLOYEE_INVITATION_NOT_FOUND'; end if;
  delete from private.atlas_employee_pin_secrets
  where restaurant_id = p_restaurant_id and invite_id = p_invite_id;
  update public.restaurant_app_state
  set payload = jsonb_set(
        jsonb_set(
          v_state.payload,
          '{employeeInvitations}',
          jsonb_set(
            v_invitations,
            array[p_invite_id],
            (v_invitations->p_invite_id) || jsonb_build_object('pinResetAt', p_reset_at),
            true
          ),
          true
        ),
        '{employeePinConfigured}',
        (case when jsonb_typeof(v_state.payload->'employeePinConfigured') = 'object'
          then v_state.payload->'employeePinConfigured' else '{}'::jsonb end)
        || jsonb_build_object(p_invite_id, false),
        true
      ),
      revision = v_state.revision + 1,
      updated_at = now()
  where restaurant_id = p_restaurant_id;
  return v_state.revision + 1;
end;
$$;

create or replace function private.atlas_prune_employee_pin_secrets()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from private.atlas_employee_pin_secrets secret
  where secret.restaurant_id = new.restaurant_id
    and not (coalesce(new.payload->'employeeInvitations', '{}'::jsonb) ? secret.invite_id);
  return new;
end;
$$;

revoke all on function private.atlas_prune_employee_pin_secrets() from public, anon, authenticated;
drop trigger if exists atlas_prune_employee_pin_secrets on public.restaurant_app_state;
create trigger atlas_prune_employee_pin_secrets
after update of payload on public.restaurant_app_state
for each row execute function private.atlas_prune_employee_pin_secrets();

revoke all on function public.atlas_get_employee_pin_hashes(uuid) from public, anon, authenticated;
revoke all on function public.atlas_get_employee_pin_hash(uuid, text) from public, anon, authenticated;
revoke all on function public.atlas_register_employee_pin(uuid, text, text) from public, anon, authenticated;
revoke all on function public.atlas_change_employee_pin(uuid, text, text, text) from public, anon, authenticated;
revoke all on function public.atlas_reset_employee_pin(uuid, text, timestamptz) from public, anon, authenticated;
grant execute on function public.atlas_get_employee_pin_hashes(uuid) to service_role;
grant execute on function public.atlas_get_employee_pin_hash(uuid, text) to service_role;
grant execute on function public.atlas_register_employee_pin(uuid, text, text) to service_role;
grant execute on function public.atlas_change_employee_pin(uuid, text, text, text) to service_role;
grant execute on function public.atlas_reset_employee_pin(uuid, text, timestamptz) to service_role;

          and coalesce(s.payload->'employeeInvitations', '{}'::jsonb) ? h.key
      ), '{}'::jsonb),
      true
    ),
    revision = revision + 1,
    updated_at = now()
where s.payload ? 'employeePinHashes';

create or replace function public.atlas_get_employee_pin_hashes(p_restaurant_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select auth.role()) <> 'service_role' then
    raise exception 'Service role required' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_object_agg(invite_id, pin_hash)
    from private.atlas_employee_pin_secrets
    where restaurant_id = p_restaurant_id
  ), '{}'::jsonb);
end;
$$;

create or replace function public.atlas_get_employee_pin_hash(p_restaurant_id uuid, p_invite_id text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare v_hash text;
begin
  if (select auth.role()) <> 'service_role' then
    raise exception 'Service role required' using errcode = '42501';
  end if;
  select pin_hash into v_hash
  from private.atlas_employee_pin_secrets
  where restaurant_id = p_restaurant_id and invite_id = p_invite_id;
  return coalesce(v_hash, '');
end;
$$;

create or replace function public.atlas_register_employee_pin(p_restaurant_id uuid, p_invite_id text, p_pin_hash text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare v_state public.restaurant_app_state%rowtype; v_existing text;
begin
  if (select auth.role()) <> 'service_role'
     or p_restaurant_id is null
     or p_invite_id !~ '^[A-Za-z0-9_-]{6,80}$'
     or p_pin_hash !~ '^[a-f0-9]{64}$' then
    raise exception 'Invalid employee PIN registration' using errcode = '42501';
  end if;
  select * into v_state from public.restaurant_app_state
  where restaurant_id = p_restaurant_id for update;
  if not found then raise exception 'RESTAURANT_STATE_NOT_FOUND'; end if;
  if not (coalesce(v_state.payload->'employeeInvitations', '{}'::jsonb) ? p_invite_id) then
    raise exception 'EMPLOYEE_INVITATION_NOT_FOUND';
  end if;
  select pin_hash into v_existing from private.atlas_employee_pin_secrets
  where restaurant_id = p_restaurant_id and invite_id = p_invite_id;
  if v_existing is not null then
    return jsonb_build_object('saved', false, 'exists', true, 'revision', v_state.revision);
  end if;
  if exists (
    select 1 from private.atlas_employee_pin_secrets
    where restaurant_id = p_restaurant_id and pin_hash = p_pin_hash
  ) then
    return jsonb_build_object('saved', false, 'duplicate', true, 'revision', v_state.revision);
  end if;
  insert into private.atlas_employee_pin_secrets(restaurant_id, invite_id, pin_hash)
  values (p_restaurant_id, p_invite_id, p_pin_hash);
  update public.restaurant_app_state
  set payload = jsonb_set(
        payload,
        '{employeePinConfigured}',
        (case when jsonb_typeof(payload->'employeePinConfigured') = 'object'
          then payload->'employeePinConfigured' else '{}'::jsonb end)
        || jsonb_build_object(p_invite_id, true),
        true
      ),
      revision = v_state.revision + 1,
      updated_at = now()
  where restaurant_id = p_restaurant_id;
  return jsonb_build_object('saved', true, 'revision', v_state.revision + 1);
end;
$$;

create or replace function public.atlas_change_employee_pin(
  p_restaurant_id uuid, p_invite_id text, p_current_hash text, p_new_hash text
) returns table(new_revision bigint)
language plpgsql
security definer
set search_path = ''
as $$
declare v_revision bigint; v_current text;
begin
  if (select auth.role()) <> 'service_role' then
    raise exception 'Service role required' using errcode = '42501';
  end if;
  select revision into v_revision
  from public.restaurant_app_state
  where restaurant_id = p_restaurant_id for update;
  if not found then raise exception 'RESTAURANT_STATE_NOT_FOUND'; end if;
  select pin_hash into v_current
  from private.atlas_employee_pin_secrets
  where restaurant_id = p_restaurant_id and invite_id = p_invite_id;
  if v_current is distinct from p_current_hash then
    raise exception 'EMPLOYEE_PIN_OLD_CODE_MISMATCH';
  end if;
  if exists (
    select 1 from private.atlas_employee_pin_secrets
    where restaurant_id = p_restaurant_id and invite_id <> p_invite_id and pin_hash = p_new_hash
  ) then
    raise exception 'EMPLOYEE_PIN_ALREADY_USED';
  end if;
  update private.atlas_employee_pin_secrets
  set pin_hash = p_new_hash, updated_at = now()
  where restaurant_id = p_restaurant_id and invite_id = p_invite_id;
  update public.restaurant_app_state
  set revision = v_revision + 1, updated_at = now()
  where restaurant_id = p_restaurant_id;
  return query select v_revision + 1;
end;
$$;

create or replace function public.atlas_reset_employee_pin(
  p_restaurant_id uuid, p_invite_id text, p_reset_at timestamptz
) returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare v_state public.restaurant_app_state%rowtype; v_invitations jsonb;
begin
  if (select auth.role()) <> 'service_role' then
    raise exception 'Service role required' using errcode = '42501';
  end if;
  select * into v_state from public.restaurant_app_state
  where restaurant_id = p_restaurant_id for update;
  if not found then raise exception 'RESTAURANT_STATE_NOT_FOUND'; end if;
  v_invitations := coalesce(v_state.payload->'employeeInvitations', '{}'::jsonb);
  if not (v_invitations ? p_invite_id) then raise exception 'EMPLOYEE_INVITATION_NOT_FOUND'; end if;
  delete from private.atlas_employee_pin_secrets
  where restaurant_id = p_restaurant_id and invite_id = p_invite_id;
  update public.restaurant_app_state
  set payload = jsonb_set(
        jsonb_set(
          v_state.payload,
          '{employeeInvitations}',
          jsonb_set(
            v_invitations,
            array[p_invite_id],
            (v_invitations->p_invite_id) || jsonb_build_object('pinResetAt', p_reset_at),
            true
          ),
          true
        ),
        '{employeePinConfigured}',
        (case when jsonb_typeof(v_state.payload->'employeePinConfigured') = 'object'
          then v_state.payload->'employeePinConfigured' else '{}'::jsonb end)
        || jsonb_build_object(p_invite_id, false),
        true
      ),
      revision = v_state.revision + 1,
      updated_at = now()
  where restaurant_id = p_restaurant_id;
  return v_state.revision + 1;
end;
$$;

create or replace function private.atlas_prune_employee_pin_secrets()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from private.atlas_employee_pin_secrets secret
  where secret.restaurant_id = new.restaurant_id
    and not (coalesce(new.payload->'employeeInvitations', '{}'::jsonb) ? secret.invite_id);
  return new;
end;
$$;

revoke all on function private.atlas_prune_employee_pin_secrets() from public, anon, authenticated;
drop trigger if exists atlas_prune_employee_pin_secrets on public.restaurant_app_state;
create trigger atlas_prune_employee_pin_secrets
after update of payload on public.restaurant_app_state
for each row execute function private.atlas_prune_employee_pin_secrets();

revoke all on function public.atlas_get_employee_pin_hashes(uuid) from public, anon, authenticated;
revoke all on function public.atlas_get_employee_pin_hash(uuid, text) from public, anon, authenticated;
revoke all on function public.atlas_register_employee_pin(uuid, text, text) from public, anon, authenticated;
revoke all on function public.atlas_change_employee_pin(uuid, text, text, text) from public, anon, authenticated;
revoke all on function public.atlas_reset_employee_pin(uuid, text, timestamptz) from public, anon, authenticated;
grant execute on function public.atlas_get_employee_pin_hashes(uuid) to service_role;
grant execute on function public.atlas_get_employee_pin_hash(uuid, text) to service_role;
grant execute on function public.atlas_register_employee_pin(uuid, text, text) to service_role;
grant execute on function public.atlas_change_employee_pin(uuid, text, text, text) to service_role;
grant execute on function public.atlas_reset_employee_pin(uuid, text, timestamptz) to service_role;
