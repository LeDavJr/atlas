create or replace function public.claim_restaurant_table_view_lock_service(
  p_restaurant_id uuid,
  p_table_key text,
  p_holder_id text,
  p_holder_name text,
  p_lease_seconds integer default 25
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_lock public.restaurant_table_view_locks%rowtype;
begin
  if auth.role() <> 'service_role' then
    raise exception 'Accès refusé';
  end if;
  if p_restaurant_id is null or coalesce(trim(p_table_key),'') = '' or coalesce(trim(p_holder_id),'') = '' then
    raise exception 'Verrou de table invalide';
  end if;
  insert into public.restaurant_table_view_locks(restaurant_id,table_key,holder_id,holder_name,expires_at,updated_at)
  values(
    p_restaurant_id,
    left(p_table_key,180),
    left(p_holder_id,180),
    coalesce(nullif(left(trim(p_holder_name),120),''),'Équipe'),
    now()+make_interval(secs=>greatest(10,least(coalesce(p_lease_seconds,25),60))),
    now()
  )
  on conflict(restaurant_id,table_key) do update set
    holder_id=excluded.holder_id,
    holder_name=excluded.holder_name,
    expires_at=excluded.expires_at,
    updated_at=now()
  where public.restaurant_table_view_locks.expires_at < now()
     or public.restaurant_table_view_locks.holder_id=excluded.holder_id
  returning * into v_lock;
  if found then
    return jsonb_build_object('claimed',true,'holderId',v_lock.holder_id,'holderName',v_lock.holder_name,'expiresAt',v_lock.expires_at);
  end if;
  select * into v_lock from public.restaurant_table_view_locks
   where restaurant_id=p_restaurant_id and table_key=p_table_key;
  return jsonb_build_object('claimed',false,'holderId',v_lock.holder_id,'holderName',v_lock.holder_name,'expiresAt',v_lock.expires_at);
end;
$$;

create or replace function public.release_restaurant_table_view_lock_service(
  p_restaurant_id uuid,
  p_table_key text,
  p_holder_id text
) returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.role() <> 'service_role' then
    raise exception 'Accès refusé';
  end if;
  delete from public.restaurant_table_view_locks
   where restaurant_id=p_restaurant_id and table_key=p_table_key and holder_id=p_holder_id;
  return found;
end;
$$;

revoke all on function public.claim_restaurant_table_view_lock_service(uuid,text,text,text,integer) from public, anon, authenticated;
grant execute on function public.claim_restaurant_table_view_lock_service(uuid,text,text,text,integer) to service_role;
revoke all on function public.release_restaurant_table_view_lock_service(uuid,text,text) from public, anon, authenticated;
grant execute on function public.release_restaurant_table_view_lock_service(uuid,text,text) to service_role;