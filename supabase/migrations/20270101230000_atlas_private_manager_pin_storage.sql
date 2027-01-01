-- Keep the restaurant-wide Admin PIN hash out of the manager-readable settings row.
create table if not exists private.restaurant_manager_pin_secrets (
  restaurant_id uuid primary key references public.restaurants(id) on delete cascade,
  pin_hash text not null check (pin_hash ~ '^[a-f0-9]{64}$'),
  updated_at timestamptz not null default now()
);

revoke all on table private.restaurant_manager_pin_secrets from public, anon, authenticated;
grant select, insert, update, delete on table private.restaurant_manager_pin_secrets to service_role;

-- Preserve the existing configured PIN before removing it from public settings.
insert into private.restaurant_manager_pin_secrets(restaurant_id,pin_hash,updated_at)
select restaurant_id, lower(settings->>'managerPinHash'), coalesce(updated_at,now())
from public.restaurant_settings
where settings ? 'managerPinHash'
  and settings->>'managerPinHash' ~* '^[a-f0-9]{64}$'
on conflict (restaurant_id) do nothing;

update public.restaurant_settings
set settings = settings - 'managerPinHash',
    updated_at = now()
where settings ? 'managerPinHash';

create or replace function public.atlas_get_manager_pin_hash(p_restaurant_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_hash text;
begin
  if (select auth.role()) <> 'service_role' then
    raise exception 'Service role required' using errcode='42501';
  end if;
  select pin_hash into v_hash
  from private.restaurant_manager_pin_secrets
  where restaurant_id = p_restaurant_id;
  return coalesce(v_hash,'');
end;
$$;

create or replace function public.atlas_set_manager_pin_hash(p_restaurant_id uuid,p_pin_hash text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select auth.role()) <> 'service_role'
     or p_restaurant_id is null
     or p_pin_hash !~ '^[a-f0-9]{64}$' then
    raise exception 'Invalid manager PIN update' using errcode='42501';
  end if;
  insert into private.restaurant_manager_pin_secrets(restaurant_id,pin_hash,updated_at)
  values (p_restaurant_id,lower(p_pin_hash),now())
  on conflict (restaurant_id) do update
    set pin_hash=excluded.pin_hash, updated_at=excluded.updated_at;
  return true;
end;
$$;

revoke all on function public.atlas_get_manager_pin_hash(uuid) from public,anon,authenticated;
revoke all on function public.atlas_set_manager_pin_hash(uuid,text) from public,anon,authenticated;
grant execute on function public.atlas_get_manager_pin_hash(uuid) to service_role;
grant execute on function public.atlas_set_manager_pin_hash(uuid,text) to service_role;
