-- Release employee PIN hashes when the corresponding employee account is deleted.
-- Keep hashes for every employee/invitation that remains in the incoming Admin payload.
CREATE OR REPLACE FUNCTION public.save_restaurant_app_state(
  p_restaurant_id uuid,
  p_payload jsonb,
  p_expected_revision bigint,
  p_source_client_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path TO ''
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
  SET payload = CASE
        WHEN jsonb_typeof(payload->'employeePinHashes') = 'object'
          THEN jsonb_set(
            p_payload,
            '{employeePinHashes}',
            (
              SELECT COALESCE(jsonb_object_agg(pin.key, pin.value), '{}'::jsonb)
              FROM jsonb_each(payload->'employeePinHashes') AS pin(key, value)
              WHERE
                EXISTS (
                  SELECT 1
                  FROM jsonb_array_elements(
                    CASE
                      WHEN jsonb_typeof(p_payload->'employees') = 'array'
                        THEN p_payload->'employees'
                      ELSE '[]'::jsonb
                    END
                  ) AS employee
                  WHERE employee->>'id' = pin.key
                )
                OR (
                  jsonb_typeof(p_payload->'employeeInvitations') = 'object'
                  AND (p_payload->'employeeInvitations' ? pin.key)
                )
            ),
            true
          )
        ELSE p_payload
      END,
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

-- One-time cleanup of orphaned PIN hashes across restaurants.
UPDATE public.restaurant_app_state AS state
SET payload = jsonb_set(
  state.payload,
  '{employeePinHashes}',
  (
    SELECT COALESCE(jsonb_object_agg(pin.key, pin.value), '{}'::jsonb)
    FROM jsonb_each(COALESCE(state.payload->'employeePinHashes', '{}'::jsonb)) AS pin(key, value)
    WHERE
      EXISTS (
        SELECT 1
        FROM jsonb_array_elements(
          CASE
            WHEN jsonb_typeof(state.payload->'employees') = 'array'
              THEN state.payload->'employees'
            ELSE '[]'::jsonb
          END
        ) AS employee
        WHERE employee->>'id' = pin.key
      )
      OR (
        jsonb_typeof(state.payload->'employeeInvitations') = 'object'
        AND (state.payload->'employeeInvitations' ? pin.key)
      )
  ),
  true
)
WHERE jsonb_typeof(state.payload->'employeePinHashes') = 'object';
