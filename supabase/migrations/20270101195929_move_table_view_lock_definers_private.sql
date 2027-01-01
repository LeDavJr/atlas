create or replace function private.claim_restaurant_table_view_lock(
  p_restaurant_id uuid,p_table_key text,p_holder_id text,p_holder_name text,p_lease_seconds integer default 25
) returns jsonb language plpgsql security definer
set search_path to 'pg_catalog','public','auth'
as $function$
declare
  v_lock public.restaurant_table_view_locks%rowtype;
  v_table_key text:=pg_catalog.btrim(coalesce(p_table_key,''));
  v_holder_id text:=pg_catalog.btrim(coalesce(p_holder_id,''));
  v_holder_name text:=pg_catalog.left(pg_catalog.btrim(coalesce(p_holder_name,'')),120);
begin
  if (select auth.uid()) is null or p_restaurant_id is null
     or v_table_key='' or pg_catalog.length(v_table_key)>180
     or v_holder_id='' or pg_catalog.length(v_holder_id)>180 then
    raise exception 'Paramètres de verrouillage invalides ou accès refusé.' using errcode='42501';
  end if;
  if not exists (
    select 1 from public.restaurant_members
    where restaurant_id=p_restaurant_id and user_id=(select auth.uid()) and status='active'
  ) then raise exception 'Accès refusé.' using errcode='42501'; end if;

  insert into public.restaurant_table_view_locks
    (restaurant_id,table_key,holder_id,holder_name,expires_at,updated_at)
  values
    (p_restaurant_id,v_table_key,v_holder_id,coalesce(nullif(v_holder_name,''),'Administration'),
     pg_catalog.now()+pg_catalog.make_interval(secs=>greatest(10,least(coalesce(p_lease_seconds,25),60))),
     pg_catalog.now())
  on conflict (restaurant_id,table_key) do update set
    holder_id=excluded.holder_id,holder_name=excluded.holder_name,
    expires_at=excluded.expires_at,updated_at=pg_catalog.now()
  where public.restaurant_table_view_locks.expires_at<pg_catalog.now()
     or public.restaurant_table_view_locks.holder_id=excluded.holder_id
  returning * into v_lock;

  if found then
    return pg_catalog.jsonb_build_object('claimed',true,'holderId',v_lock.holder_id,
      'holderName',v_lock.holder_name,'expiresAt',v_lock.expires_at);
  end if;
  select * into v_lock from public.restaurant_table_view_locks
  where restaurant_id=p_restaurant_id and table_key=v_table_key;
  return pg_catalog.jsonb_build_object('claimed',false,'holderId',v_lock.holder_id,
    'holderName',v_lock.holder_name,'expiresAt',v_lock.expires_at);
end
$function$;

create or replace function private.release_restaurant_table_view_lock(
  p_restaurant_id uuid,p_table_key text,p_holder_id text
) returns boolean language plpgsql security definer
set search_path to 'pg_catalog','public','auth'
as $function$
declare
  v_table_key text:=pg_catalog.btrim(coalesce(p_table_key,''));
  v_holder_id text:=pg_catalog.btrim(coalesce(p_holder_id,''));
begin
  if (select auth.uid()) is null or p_restaurant_id is null
     or v_table_key='' or pg_catalog.length(v_table_key)>180
     or v_holder_id='' or pg_catalog.length(v_holder_id)>180 then
    raise exception 'Paramètres de verrouillage invalides ou accès refusé.' using errcode='42501';
  end if;
  if not exists (
    select 1 from public.restaurant_members
    where restaurant_id=p_restaurant_id and user_id=(select auth.uid()) and status='active'
  ) then raise exception 'Accès refusé.' using errcode='42501'; end if;
  delete from public.restaurant_table_view_locks
  where restaurant_id=p_restaurant_id and table_key=v_table_key and holder_id=v_holder_id;
  return found;
end
$function$;

revoke all on function private.claim_restaurant_table_view_lock(uuid,text,text,text,integer) from public,anon;
revoke all on function private.release_restaurant_table_view_lock(uuid,text,text) from public,anon;
grant execute on function private.claim_restaurant_table_view_lock(uuid,text,text,text,integer) to authenticated;
grant execute on function private.release_restaurant_table_view_lock(uuid,text,text) to authenticated;

create or replace function public.claim_restaurant_table_view_lock(
  p_restaurant_id uuid,p_table_key text,p_holder_id text,p_holder_name text,p_lease_seconds integer default 25
) returns jsonb language sql security invoker set search_path to ''
as $function$
  select private.claim_restaurant_table_view_lock(p_restaurant_id,p_table_key,p_holder_id,p_holder_name,p_lease_seconds);
$function$;

create or replace function public.release_restaurant_table_view_lock(
  p_restaurant_id uuid,p_table_key text,p_holder_id text
) returns boolean language sql security invoker set search_path to ''
as $function$
  select private.release_restaurant_table_view_lock(p_restaurant_id,p_table_key,p_holder_id);
$function$;

revoke all on function public.claim_restaurant_table_view_lock(uuid,text,text,text,integer) from public,anon;
revoke all on function public.release_restaurant_table_view_lock(uuid,text,text) from public,anon;
grant execute on function public.claim_restaurant_table_view_lock(uuid,text,text,text,integer) to authenticated;
grant execute on function public.release_restaurant_table_view_lock(uuid,text,text) to authenticated;