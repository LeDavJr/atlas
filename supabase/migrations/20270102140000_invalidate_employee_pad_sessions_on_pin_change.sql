-- Changing an employee PIN invalidates every previously issued PAD session.
-- The changing device receives a fresh token bound to the new reset generation.
create or replace function public.atlas_change_employee_pin(
  p_restaurant_id uuid, p_invite_id text, p_current_hash text, p_new_hash text
) returns table(new_revision bigint)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_state public.restaurant_app_state%rowtype;
  v_current text;
  v_invitations jsonb;
  v_reset_at timestamptz := clock_timestamp();
begin
  if (select auth.role()) <> 'service_role'
     or p_restaurant_id is null
     or p_invite_id !~ '^[A-Za-z0-9_-]{6,80}$'
     or p_current_hash !~ '^[a-f0-9]{64}$'
     or p_new_hash !~ '^[a-f0-9]{64}$' then
    raise exception 'Invalid employee PIN change' using errcode = '42501';
  end if;
  select * into v_state from public.restaurant_app_state
  where restaurant_id = p_restaurant_id for update;
  if not found then raise exception 'RESTAURANT_STATE_NOT_FOUND'; end if;
  v_invitations := coalesce(v_state.payload->'employeeInvitations', '{}'::jsonb);
  if not (v_invitations ? p_invite_id) then raise exception 'EMPLOYEE_INVITATION_NOT_FOUND'; end if;
  select pin_hash into v_current from private.atlas_employee_pin_secrets
  where restaurant_id = p_restaurant_id and invite_id = p_invite_id for update;
  if v_current is distinct from p_current_hash then raise exception 'EMPLOYEE_PIN_OLD_CODE_MISMATCH'; end if;
  if exists (
    select 1 from private.atlas_employee_pin_secrets
    where restaurant_id = p_restaurant_id and invite_id <> p_invite_id and pin_hash = p_new_hash
  ) then raise exception 'EMPLOYEE_PIN_ALREADY_USED'; end if;
  update private.atlas_employee_pin_secrets
  set pin_hash = p_new_hash, updated_at = v_reset_at
  where restaurant_id = p_restaurant_id and invite_id = p_invite_id;
  update public.restaurant_app_state
  set payload = jsonb_set(
        v_state.payload,
        '{employeeInvitations}',
        jsonb_set(v_invitations, array[p_invite_id],
          (v_invitations->p_invite_id) || jsonb_build_object('pinResetAt', v_reset_at), true),
        true
      ),
      revision = v_state.revision + 1,
      updated_at = v_reset_at
  where restaurant_id = p_restaurant_id;
  return query select v_state.revision + 1;
end;
$$;
revoke all on function public.atlas_change_employee_pin(uuid,text,text,text) from public, anon, authenticated;
grant execute on function public.atlas_change_employee_pin(uuid,text,text,text) to service_role;
