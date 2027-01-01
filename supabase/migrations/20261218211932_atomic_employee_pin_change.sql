create or replace function public.atlas_change_employee_pin(
  p_restaurant_id uuid,
  p_invite_id text,
  p_current_hash text,
  p_new_hash text
)
returns table(new_revision bigint)
language plpgsql
security definer
set search_path = public
as $$
declare
  current_payload jsonb;
  current_revision bigint;
  current_hash text;
  duplicate_exists boolean;
begin
  select coalesce(s.payload, '{}'::jsonb), coalesce(s.revision, 0)::bigint
    into current_payload, current_revision
  from public.restaurant_app_state s
  where s.restaurant_id = p_restaurant_id
  for update;

  if not found then
    raise exception 'RESTAURANT_STATE_NOT_FOUND';
  end if;

  current_hash := current_payload->'employeePinHashes'->>p_invite_id;
  if current_hash is distinct from p_current_hash then
    raise exception 'EMPLOYEE_PIN_OLD_CODE_MISMATCH';
  end if;

  select exists (
    select 1
    from jsonb_each_text(coalesce(current_payload->'employeePinHashes', '{}'::jsonb)) h
    where h.key <> p_invite_id and h.value = p_new_hash
  ) into duplicate_exists;

  if duplicate_exists then
    raise exception 'EMPLOYEE_PIN_ALREADY_USED';
  end if;

  update public.restaurant_app_state
  set payload = jsonb_set(
        current_payload,
        '{employeePinHashes}',
        (coalesce(current_payload->'employeePinHashes', '{}'::jsonb) - p_invite_id)
          || jsonb_build_object(p_invite_id, p_new_hash),
        true
      ),
      revision = current_revision + 1,
      updated_at = now()
  where restaurant_id = p_restaurant_id;

  return query select current_revision + 1;
end;
$$;

revoke all on function public.atlas_change_employee_pin(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.atlas_change_employee_pin(uuid, text, text, text) to service_role;