
CREATE TABLE public.restaurant_app_state (
  restaurant_id uuid PRIMARY KEY REFERENCES public.restaurants(id) ON DELETE CASCADE,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0),
  updated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  source_client_id uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.restaurant_app_state ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE ON public.restaurant_app_state TO authenticated;

CREATE POLICY "restaurant_app_state_member_read"
ON public.restaurant_app_state
FOR SELECT TO authenticated
USING (private.has_restaurant_role(restaurant_id, NULL));

CREATE POLICY "restaurant_app_state_manager_insert"
ON public.restaurant_app_state
FOR INSERT TO authenticated
WITH CHECK (private.has_restaurant_role(restaurant_id, ARRAY['owner','manager']));

CREATE POLICY "restaurant_app_state_manager_update"
ON public.restaurant_app_state
FOR UPDATE TO authenticated
USING (private.has_restaurant_role(restaurant_id, ARRAY['owner','manager']))
WITH CHECK (private.has_restaurant_role(restaurant_id, ARRAY['owner','manager']));

CREATE OR REPLACE FUNCTION public.save_restaurant_app_state(
  p_restaurant_id uuid,
  p_payload jsonb,
  p_expected_revision bigint,
  p_source_client_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE
  v_state public.restaurant_app_state%ROWTYPE;
BEGIN
  IF p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object' THEN
    RAISE EXCEPTION 'Payload must be a JSON object' USING ERRCODE = '22023';
  END IF;

  IF p_expected_revision < 0 THEN
    RAISE EXCEPTION 'Expected revision must be non-negative' USING ERRCODE = '22023';
  END IF;

  IF p_expected_revision = 0 THEN
    INSERT INTO public.restaurant_app_state (
      restaurant_id, payload, revision, updated_by, source_client_id, updated_at
    )
    VALUES (
      p_restaurant_id, p_payload, 1, (SELECT auth.uid()), p_source_client_id, now()
    )
    ON CONFLICT (restaurant_id) DO NOTHING
    RETURNING * INTO v_state;

    IF FOUND THEN
      RETURN jsonb_build_object(
        'saved', true, 'revision', v_state.revision,
        'payload', v_state.payload, 'updated_at', v_state.updated_at
      );
    END IF;
  END IF;

  UPDATE public.restaurant_app_state
  SET payload = p_payload,
      revision = revision + 1,
      updated_by = (SELECT auth.uid()),
      source_client_id = p_source_client_id,
      updated_at = now()
  WHERE restaurant_id = p_restaurant_id
    AND revision = p_expected_revision
  RETURNING * INTO v_state;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'saved', true, 'revision', v_state.revision,
      'payload', v_state.payload, 'updated_at', v_state.updated_at
    );
  END IF;

  SELECT * INTO v_state
  FROM public.restaurant_app_state
  WHERE restaurant_id = p_restaurant_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Restaurant state is not available' USING ERRCODE = 'P0002';
  END IF;

  RETURN jsonb_build_object(
    'saved', false, 'conflict', true, 'revision', v_state.revision,
    'payload', v_state.payload, 'updated_at', v_state.updated_at
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.save_restaurant_app_state(uuid, jsonb, bigint, uuid)
FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_restaurant_app_state(uuid, jsonb, bigint, uuid)
TO authenticated;

DO $realtime$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime')
     AND NOT EXISTS (
       SELECT 1 FROM pg_publication_tables
       WHERE pubname = 'supabase_realtime'
         AND schemaname = 'public'
         AND tablename = 'restaurant_app_state'
     ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.restaurant_app_state;
  END IF;
END;
$realtime$;
