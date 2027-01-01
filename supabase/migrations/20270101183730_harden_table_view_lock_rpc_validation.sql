CREATE OR REPLACE FUNCTION public.claim_restaurant_table_view_lock(
  p_restaurant_id uuid,
  p_table_key text,
  p_holder_id text,
  p_holder_name text,
  p_lease_seconds integer DEFAULT 25
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog','public','auth'
AS $function$
DECLARE
  v_lock public.restaurant_table_view_locks%rowtype;
  v_table_key text := pg_catalog.btrim(coalesce(p_table_key,''));
  v_holder_id text := pg_catalog.btrim(coalesce(p_holder_id,''));
  v_holder_name text := pg_catalog.left(pg_catalog.btrim(coalesce(p_holder_name,'')),120);
BEGIN
  IF (SELECT auth.uid()) IS NULL OR p_restaurant_id IS NULL
     OR v_table_key='' OR pg_catalog.length(v_table_key)>180
     OR v_holder_id='' OR pg_catalog.length(v_holder_id)>180 THEN
    RAISE EXCEPTION 'Paramètres de verrouillage invalides ou accès refusé.' USING ERRCODE='42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.restaurant_members
    WHERE restaurant_id=p_restaurant_id
      AND user_id=(SELECT auth.uid())
      AND status='active'
  ) THEN
    RAISE EXCEPTION 'Accès refusé.' USING ERRCODE='42501';
  END IF;

  INSERT INTO public.restaurant_table_view_locks
    (restaurant_id,table_key,holder_id,holder_name,expires_at,updated_at)
  VALUES
    (p_restaurant_id,v_table_key,v_holder_id,
     coalesce(nullif(v_holder_name,''),'Administration'),
     pg_catalog.now()+pg_catalog.make_interval(secs=>greatest(10,least(coalesce(p_lease_seconds,25),60))),
     pg_catalog.now())
  ON CONFLICT (restaurant_id,table_key) DO UPDATE SET
    holder_id=excluded.holder_id,
    holder_name=excluded.holder_name,
    expires_at=excluded.expires_at,
    updated_at=pg_catalog.now()
  WHERE public.restaurant_table_view_locks.expires_at < pg_catalog.now()
     OR public.restaurant_table_view_locks.holder_id=excluded.holder_id
  RETURNING * INTO v_lock;

  IF FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'claimed',true,'holderId',v_lock.holder_id,
      'holderName',v_lock.holder_name,'expiresAt',v_lock.expires_at
    );
  END IF;
  SELECT * INTO v_lock
  FROM public.restaurant_table_view_locks
  WHERE restaurant_id=p_restaurant_id AND table_key=v_table_key;
  RETURN pg_catalog.jsonb_build_object(
    'claimed',false,'holderId',v_lock.holder_id,
    'holderName',v_lock.holder_name,'expiresAt',v_lock.expires_at
  );
END
$function$;

CREATE OR REPLACE FUNCTION public.release_restaurant_table_view_lock(
  p_restaurant_id uuid,
  p_table_key text,
  p_holder_id text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog','public','auth'
AS $function$
DECLARE
  v_table_key text := pg_catalog.btrim(coalesce(p_table_key,''));
  v_holder_id text := pg_catalog.btrim(coalesce(p_holder_id,''));
BEGIN
  IF (SELECT auth.uid()) IS NULL OR p_restaurant_id IS NULL
     OR v_table_key='' OR pg_catalog.length(v_table_key)>180
     OR v_holder_id='' OR pg_catalog.length(v_holder_id)>180 THEN
    RAISE EXCEPTION 'Paramètres de verrouillage invalides ou accès refusé.' USING ERRCODE='42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.restaurant_members
    WHERE restaurant_id=p_restaurant_id
      AND user_id=(SELECT auth.uid())
      AND status='active'
  ) THEN
    RAISE EXCEPTION 'Accès refusé.' USING ERRCODE='42501';
  END IF;
  DELETE FROM public.restaurant_table_view_locks
  WHERE restaurant_id=p_restaurant_id
    AND table_key=v_table_key
    AND holder_id=v_holder_id;
  RETURN FOUND;
END
$function$;