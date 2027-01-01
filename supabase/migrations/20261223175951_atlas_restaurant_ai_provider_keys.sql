
create schema if not exists private;

create table if not exists private.atlas_restaurant_ai_keys (
  restaurant_id uuid primary key references public.restaurants(id) on delete cascade,
  vault_secret_id uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

revoke all on schema private from public, anon, authenticated;
revoke all on table private.atlas_restaurant_ai_keys from public, anon, authenticated;
grant usage on schema private to service_role;
grant select, insert, update, delete on table private.atlas_restaurant_ai_keys to service_role;

create or replace function public.atlas_set_restaurant_ai_key(p_restaurant_id uuid, p_api_key text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  new_secret_id uuid;
  old_secret_id uuid;
begin
  if p_api_key is null or length(trim(p_api_key)) < 20 or length(p_api_key) > 500 then
    raise exception 'Clé API invalide.';
  end if;

  select vault_secret_id into old_secret_id
  from private.atlas_restaurant_ai_keys
  where restaurant_id = p_restaurant_id;

  new_secret_id := vault.create_secret(p_api_key, 'atlas_openai_' || p_restaurant_id::text, 'Clé OpenAI du restaurant ATLAS');

  insert into private.atlas_restaurant_ai_keys (restaurant_id, vault_secret_id, updated_at)
  values (p_restaurant_id, new_secret_id, now())
  on conflict (restaurant_id) do update
    set vault_secret_id = excluded.vault_secret_id, updated_at = now();

  if old_secret_id is not null then
    delete from vault.secrets where id = old_secret_id;
  end if;
end;
$$;

create or replace function public.atlas_get_restaurant_ai_key(p_restaurant_id uuid)
returns text
language sql
security definer
set search_path = ''
as $$
  select ds.decrypted_secret
  from private.atlas_restaurant_ai_keys k
  join vault.decrypted_secrets ds on ds.id = k.vault_secret_id
  where k.restaurant_id = p_restaurant_id
  limit 1;
$$;

create or replace function public.atlas_delete_restaurant_ai_key(p_restaurant_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  old_secret_id uuid;
begin
  delete from private.atlas_restaurant_ai_keys
  where restaurant_id = p_restaurant_id
  returning vault_secret_id into old_secret_id;

  if old_secret_id is not null then
    delete from vault.secrets where id = old_secret_id;
  end if;
end;
$$;

revoke all on function public.atlas_set_restaurant_ai_key(uuid, text) from public, anon, authenticated;
revoke all on function public.atlas_get_restaurant_ai_key(uuid) from public, anon, authenticated;
revoke all on function public.atlas_delete_restaurant_ai_key(uuid) from public, anon, authenticated;
grant execute on function public.atlas_set_restaurant_ai_key(uuid, text) to service_role;
grant execute on function public.atlas_get_restaurant_ai_key(uuid) to service_role;
grant execute on function public.atlas_delete_restaurant_ai_key(uuid) to service_role;
