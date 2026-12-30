-- Move employee PIN hashes out of the broadly readable restaurant_app_state JSON.
-- The JSON field remains as a boolean status map only; it never contains a hash.

CREATE TABLE IF NOT EXISTS public.restaurant_employee_pin_credentials (
  restaurant_id uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  employee_invite_id text NOT NULL,
  pin_hash text NOT NULL CHECK (pin_hash ~ '^[a-f0-9]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT restaurant_employee_pin_credentials_pkey PRIMARY KEY (restaurant_id, employee_invite_id)
);
CREATE INDEX IF NOT EXISTS restaurant_employee_pin_credentials_pin_lookup_idx
  ON public.restaurant_employee_pin_credentials (restaurant_id, pin_hash);
CREATE INDEX IF NOT EXISTS restaurant_employee_pin_credentials_hash_idx
  ON public.restaurant_employee_pin_credentials (pin_hash);

ALTER TABLE public.restaurant_employee_pin_credentials ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.restaurant_employee_pin_credentials FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.restaurant_employee_pin_credentials TO service_role;

-- Backfill every well-formed credential that still belongs to an employee/invitation.
-- Existing duplicate PINs remain stored (the old kiosk already rejected ambiguous matches)
-- so the migration never silently erases a worker's existing credential.
WITH legacy AS (
  SELECT
    state.restaurant_id,
    pin.key AS employee_invite_id,
    lower(pin.value #>> '{}') AS pin_hash
  FROM public.restaurant_app_state AS state
  CROSS JOIN LATERAL jsonb_each(
    CASE
      WHEN jsonb_typeof(state.payload->'employeePinHashes') = 'object'
        THEN state.payload->'employeePinHashes'
      ELSE '{}'::jsonb
    END
  ) AS pin(key, value)
  WHERE jsonb_typeof(pin.value) = 'string'
    AND lower(pin.value #>> '{}') ~ '^[a-f0-9]{64}$'
    AND (
      EXISTS (
        SELECT 1
        FROM jsonb_array_elements(
          CASE WHEN jsonb_typeof(state.payload->'employees') = 'array'
            THEN state.payload->'employees' ELSE '[]'::jsonb END
        ) AS employee
        WHERE employee->>'id' = pin.key
      )
      OR (
        jsonb_typeof(state.payload->'employeeInvitations') = 'object'
        AND state.payload->'employeeInvitations' ? pin.key
      )
    )
)
INSERT INTO public.restaurant_employee_pin_credentials (
  restaurant_id, employee_invite_id, pin_hash
)
SELECT restaurant_id, employee_invite_id, pin_hash
FROM legacy
ON CONFLICT (restaurant_id, employee_invite_id) DO NOTHING;

-- Replace hashes in the JSON payload with non-sensitive presence markers.
UPDATE public.restaurant_app_state AS state
SET payload = jsonb_set(
  state.payload - 'employeePinHashes',
  '{employeePinHashes}',
  COALESCE((
    SELECT jsonb_object_agg(credentials.employee_invite_id, true)
    FROM public.restaurant_employee_pin_credentials AS credentials
    WHERE credentials.restaurant_id = state.restaurant_id
  ), '{}'::jsonb),
  true
)
WHERE state.payload ? 'employeePinHashes';

-- Return only boolean PIN-presence markers to authorized Admin saves. The helper
-- is SECURITY DEFINER because ordinary restaurant members must never read the
-- credential table itself.
CREATE OR REPLACE FUNCTION public.atlas_sync_employee_pin_markers(
  p_restaurant_id uuid,
  p_payload jsonb,
  p_allow_legacy_import boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_pin_status jsonb;
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    IF auth.uid() IS NULL OR NOT EXISTS (
      SELECT 1
      FROM public.restaurant_members AS membership
      WHERE membership.restaurant_id = p_restaurant_id
        AND membership.user_id = auth.uid()
        AND membership.status = 'active'
        AND to_jsonb(membership.roles) ?| ARRAY['owner','manager']::text[]
    ) THEN
      RAISE EXCEPTION 'Not authorized to synchronize employee PIN status' USING ERRCODE = '42501';
    END IF;
  END IF;

  IF p_allow_legacy_import AND jsonb_typeof(p_payload->'employeePinHashes') = 'object' THEN
    INSERT INTO public.restaurant_employee_pin_credentials (
      restaurant_id, employee_invite_id, pin_hash
    )
    SELECT
      p_restaurant_id,
      pin.key,
      lower(pin.value #>> '{}')
    FROM jsonb_each(p_payload->'employeePinHashes') AS pin(key, value)
    WHERE pin.key ~ '^[A-Za-z0-9_-]{6,80}$'
      AND jsonb_typeof(pin.value) = 'string'
      AND lower(pin.value #>> '{}') ~ '^[a-f0-9]{64}$'
      AND (
        EXISTS (
          SELECT 1
          FROM jsonb_array_elements(
            CASE WHEN jsonb_typeof(p_payload->'employees') = 'array'
              THEN p_payload->'employees' ELSE '[]'::jsonb END
          ) AS employee
          WHERE employee->>'id' = pin.key
        )
        OR (
          jsonb_typeof(p_payload->'employeeInvitations') = 'object'
          AND (p_payload->'employeeInvitations' ? pin.key)
        )
      )
    ON CONFLICT (restaurant_id, employee_invite_id) DO NOTHING;
  END IF;

  SELECT COALESCE(jsonb_object_agg(credentials.employee_invite_id, true), '{}'::jsonb)
  INTO v_pin_status
  FROM public.restaurant_employee_pin_credentials AS credentials
  WHERE credentials.restaurant_id = p_restaurant_id
    AND (
      EXISTS (
        SELECT 1
        FROM jsonb_array_elements(
          CASE WHEN jsonb_typeof(p_payload->'employees') = 'array'
            THEN p_payload->'employees' ELSE '[]'::jsonb END
        ) AS employee
        WHERE employee->>'id' = credentials.employee_invite_id
      )
      OR (
        jsonb_typeof(p_payload->'employeeInvitations') = 'object'
        AND (p_payload->'employeeInvitations' ? credentials.employee_invite_id)
      )
    );

  DELETE FROM public.restaurant_employee_pin_credentials AS credentials
  WHERE credentials.restaurant_id = p_restaurant_id
    AND NOT (
      EXISTS (
        SELECT 1
        FROM jsonb_array_elements(
          CASE WHEN jsonb_typeof(p_payload->'employees') = 'array'
            THEN p_payload->'employees' ELSE '[]'::jsonb END
        ) AS employee
        WHERE employee->>'id' = credentials.employee_invite_id
      )
      OR (
        jsonb_typeof(p_payload->'employeeInvitations') = 'object'
        AND (p_payload->'employeeInvitations' ? credentials.employee_invite_id)
      )
    );

  RETURN COALESCE(v_pin_status, '{}'::jsonb);
END;
$function$;

REVOKE ALL ON FUNCTION public.atlas_sync_employee_pin_markers(uuid, jsonb, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.atlas_sync_employee_pin_markers(uuid, jsonb, boolean) TO authenticated, service_role;

-- Save Admin payloads without ever accepting PIN hashes from the browser.
-- Preserve only server-backed boolean presence markers and remove credentials
-- for employees/invitations that have actually been deleted.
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
  v_payload jsonb;
  v_pin_status jsonb;
BEGIN
  IF p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object' THEN
    RAISE EXCEPTION 'Payload must be a JSON object' USING ERRCODE = '22023';
  END IF;
  IF p_expected_revision < 0 THEN
    RAISE EXCEPTION 'Expected revision must be non-negative' USING ERRCODE = '22023';
  END IF;

  v_payload := p_payload - 'employeePinHashes';

  IF p_expected_revision = 0 THEN
    INSERT INTO public.restaurant_app_state (
      restaurant_id, payload, revision, updated_by, source_client_id, updated_at
    )
    VALUES (
      p_restaurant_id,
      jsonb_set(v_payload, '{employeePinHashes}', '{}'::jsonb, true),
      1, (SELECT auth.uid()), p_source_client_id, now()
    )
    ON CONFLICT (restaurant_id) DO NOTHING
    RETURNING * INTO v_state;

    IF FOUND THEN
      -- A brand-new cloud state may be seeded from an older local Admin cache.
      -- Import those legacy hashes once into the protected table, then return
      -- only boolean presence markers to the browser.
      v_pin_status := public.atlas_sync_employee_pin_markers(p_restaurant_id, p_payload, true);
      UPDATE public.restaurant_app_state
      SET payload = jsonb_set(payload, '{employeePinHashes}', v_pin_status, true)
      WHERE restaurant_id = p_restaurant_id
      RETURNING * INTO v_state;
      RETURN jsonb_build_object(
        'saved', true, 'revision', v_state.revision,
        'payload', v_state.payload, 'updated_at', v_state.updated_at
      );
    END IF;
  END IF;

  -- Serialize against PIN registration/reset/change before deriving the status markers.
  SELECT * INTO v_state
  FROM public.restaurant_app_state
  WHERE restaurant_id = p_restaurant_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Restaurant state is not available' USING ERRCODE = 'P0002';
  END IF;
  IF v_state.revision <> p_expected_revision THEN
    RETURN jsonb_build_object(
      'saved', false, 'conflict', true, 'revision', v_state.revision,
      'payload', v_state.payload, 'updated_at', v_state.updated_at
    );
  END IF;

  -- The privileged helper returns only presence markers and removes credentials
  -- for employees that were deleted from the Admin payload.
  v_pin_status := public.atlas_sync_employee_pin_markers(p_restaurant_id, p_payload, false);

  UPDATE public.restaurant_app_state
  SET payload = jsonb_set(v_payload, '{employeePinHashes}', v_pin_status, true),
      revision = revision + 1,
      updated_by = (SELECT auth.uid()),
      source_client_id = p_source_client_id,
      updated_at = now()
  WHERE restaurant_id = p_restaurant_id
    AND revision = p_expected_revision
  RETURNING * INTO v_state;

  IF FOUND THEN
    DELETE FROM public.restaurant_employee_pin_credentials AS credentials
    WHERE credentials.restaurant_id = p_restaurant_id
      AND NOT (
        EXISTS (
          SELECT 1
          FROM jsonb_array_elements(
            CASE WHEN jsonb_typeof(p_payload->'employees') = 'array'
              THEN p_payload->'employees' ELSE '[]'::jsonb END
          ) AS employee
          WHERE employee->>'id' = credentials.employee_invite_id
        )
        OR (
          jsonb_typeof(p_payload->'employeeInvitations') = 'object'
          AND (p_payload->'employeeInvitations' ? credentials.employee_invite_id)
        )
      );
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

-- Register the first employee PIN. The unique constraint makes duplicate PIN
-- checks race-safe across concurrent PADs.
CREATE OR REPLACE FUNCTION public.atlas_register_employee_pin_service(
  p_restaurant_id uuid,
  p_invite_id text,
  p_pin_hash text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_state public.restaurant_app_state%ROWTYPE;
  v_existing text;
  v_invitation jsonb;
BEGIN
  IF p_pin_hash !~ '^[a-f0-9]{64}$' OR p_invite_id !~ '^[A-Za-z0-9_-]{6,80}$' THEN
    RAISE EXCEPTION 'EMPLOYEE_PIN_INVALID' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_state
  FROM public.restaurant_app_state
  WHERE restaurant_id = p_restaurant_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'RESTAURANT_STATE_NOT_FOUND' USING ERRCODE = 'P0002'; END IF;

  v_invitation := v_state.payload->'employeeInvitations'->p_invite_id;
  IF jsonb_typeof(v_invitation) IS DISTINCT FROM 'object'
     OR v_invitation->>'type' <> 'atlas-employee-demo'
     OR v_invitation->>'inviteId' <> p_invite_id
     OR jsonb_typeof(v_invitation->'employee') <> 'object' THEN
    RAISE EXCEPTION 'EMPLOYEE_INVITATION_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;

  SELECT pin_hash INTO v_existing
  FROM public.restaurant_employee_pin_credentials
  WHERE restaurant_id = p_restaurant_id AND employee_invite_id = p_invite_id
  FOR UPDATE;

  IF FOUND THEN
    IF v_existing <> p_pin_hash THEN RAISE EXCEPTION 'EMPLOYEE_PIN_ALREADY_SET' USING ERRCODE = 'P0001'; END IF;
    RETURN jsonb_build_object('saved', true, 'revision', v_state.revision, 'already_registered', true);
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.restaurant_employee_pin_credentials
    WHERE restaurant_id = p_restaurant_id AND pin_hash = p_pin_hash
      AND employee_invite_id <> p_invite_id
  ) THEN
    RAISE EXCEPTION 'EMPLOYEE_PIN_ALREADY_USED' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.restaurant_employee_pin_credentials (restaurant_id, employee_invite_id, pin_hash)
  VALUES (p_restaurant_id, p_invite_id, p_pin_hash);

  UPDATE public.restaurant_app_state
  SET payload = jsonb_set(
        COALESCE(payload, '{}'::jsonb),
        '{employeePinHashes}',
        COALESCE(payload->'employeePinHashes', '{}'::jsonb) || jsonb_build_object(p_invite_id, true),
        true
      ),
      revision = revision + 1,
      updated_at = now()
  WHERE restaurant_id = p_restaurant_id
  RETURNING * INTO v_state;

  RETURN jsonb_build_object('saved', true, 'revision', v_state.revision);
EXCEPTION
  WHEN unique_violation THEN
    RAISE EXCEPTION 'EMPLOYEE_PIN_ALREADY_USED' USING ERRCODE = '23505';
END;
$function$;

-- Change a PIN atomically, update its reset generation, and invalidate old sessions.
CREATE OR REPLACE FUNCTION public.atlas_change_employee_pin_service(
  p_restaurant_id uuid,
  p_invite_id text,
  p_current_hash text,
  p_new_hash text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_state public.restaurant_app_state%ROWTYPE;
  v_existing text;
  v_invitation jsonb;
  v_timestamp timestamptz := now();
BEGIN
  IF p_current_hash !~ '^[a-f0-9]{64}$' OR p_new_hash !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'EMPLOYEE_PIN_INVALID' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_state
  FROM public.restaurant_app_state
  WHERE restaurant_id = p_restaurant_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'RESTAURANT_STATE_NOT_FOUND' USING ERRCODE = 'P0002'; END IF;

  SELECT pin_hash INTO v_existing
  FROM public.restaurant_employee_pin_credentials
  WHERE restaurant_id = p_restaurant_id AND employee_invite_id = p_invite_id
  FOR UPDATE;
  IF NOT FOUND OR v_existing <> p_current_hash THEN
    RAISE EXCEPTION 'EMPLOYEE_PIN_OLD_CODE_MISMATCH' USING ERRCODE = 'P0001';
  END IF;

  v_invitation := v_state.payload->'employeeInvitations'->p_invite_id;
  IF jsonb_typeof(v_invitation) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'EMPLOYEE_INVITATION_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.restaurant_employee_pin_credentials
    WHERE restaurant_id = p_restaurant_id AND pin_hash = p_new_hash
      AND employee_invite_id <> p_invite_id
  ) THEN
    RAISE EXCEPTION 'EMPLOYEE_PIN_ALREADY_USED' USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.restaurant_employee_pin_credentials
  SET pin_hash = p_new_hash, updated_at = v_timestamp
  WHERE restaurant_id = p_restaurant_id AND employee_invite_id = p_invite_id;

  v_invitation := jsonb_set(v_invitation, '{pinResetAt}', to_jsonb(v_timestamp::text), true);
  UPDATE public.restaurant_app_state
  SET payload = jsonb_set(
        jsonb_set(COALESCE(payload, '{}'::jsonb), ARRAY['employeeInvitations', p_invite_id], v_invitation, true),
        '{employeePinHashes}',
        COALESCE(payload->'employeePinHashes', '{}'::jsonb) || jsonb_build_object(p_invite_id, true),
        true
      ),
      revision = revision + 1,
      updated_at = v_timestamp
  WHERE restaurant_id = p_restaurant_id
  RETURNING * INTO v_state;

  RETURN jsonb_build_object('saved', true, 'revision', v_state.revision, 'pin_reset_at', v_timestamp);
EXCEPTION
  WHEN unique_violation THEN
    RAISE EXCEPTION 'EMPLOYEE_PIN_ALREADY_USED' USING ERRCODE = '23505';
END;
$function$;

-- Admin reset: remove the credential and rotate the invitation generation.
CREATE OR REPLACE FUNCTION public.atlas_reset_employee_pin_service(
  p_restaurant_id uuid,
  p_invite_id text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_state public.restaurant_app_state%ROWTYPE;
  v_invitation jsonb;
  v_timestamp timestamptz := now();
BEGIN
  SELECT * INTO v_state
  FROM public.restaurant_app_state
  WHERE restaurant_id = p_restaurant_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'RESTAURANT_STATE_NOT_FOUND' USING ERRCODE = 'P0002'; END IF;

  v_invitation := v_state.payload->'employeeInvitations'->p_invite_id;
  IF jsonb_typeof(v_invitation) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'EMPLOYEE_INVITATION_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;

  DELETE FROM public.restaurant_employee_pin_credentials
  WHERE restaurant_id = p_restaurant_id AND employee_invite_id = p_invite_id;

  v_invitation := jsonb_set(v_invitation, '{pinResetAt}', to_jsonb(v_timestamp::text), true);
  UPDATE public.restaurant_app_state
  SET payload = jsonb_set(
        jsonb_set(COALESCE(payload, '{}'::jsonb), ARRAY['employeeInvitations', p_invite_id], v_invitation, true),
        '{employeePinHashes}',
        COALESCE(payload->'employeePinHashes', '{}'::jsonb) - p_invite_id,
        true
      ),
      revision = revision + 1,
      updated_at = v_timestamp
  WHERE restaurant_id = p_restaurant_id
  RETURNING * INTO v_state;

  RETURN jsonb_build_object('reset', true, 'revision', v_state.revision, 'pin_reset_at', v_timestamp);
END;
$function$;

REVOKE ALL ON FUNCTION public.atlas_register_employee_pin_service(uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.atlas_change_employee_pin_service(uuid, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.atlas_reset_employee_pin_service(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atlas_register_employee_pin_service(uuid, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.atlas_change_employee_pin_service(uuid, text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.atlas_reset_employee_pin_service(uuid, text) TO service_role;

      AND jsonb_typeof(pin.value) = 'string'
      AND lower(pin.value #>> '{}') ~ '^[a-f0-9]{64}  FROM public.restaurant_employee_pin_credentials AS credentials
  WHERE credentials.restaurant_id = p_restaurant_id
    AND (
      EXISTS (
        SELECT 1
        FROM jsonb_array_elements(
          CASE WHEN jsonb_typeof(p_payload->'employees') = 'array'
            THEN p_payload->'employees' ELSE '[]'::jsonb END
        ) AS employee
        WHERE employee->>'id' = credentials.employee_invite_id
      )
      OR (
        jsonb_typeof(p_payload->'employeeInvitations') = 'object'
        AND (p_payload->'employeeInvitations' ? credentials.employee_invite_id)
      )
    );

  DELETE FROM public.restaurant_employee_pin_credentials AS credentials
  WHERE credentials.restaurant_id = p_restaurant_id
    AND NOT (
      EXISTS (
        SELECT 1
        FROM jsonb_array_elements(
          CASE WHEN jsonb_typeof(p_payload->'employees') = 'array'
            THEN p_payload->'employees' ELSE '[]'::jsonb END
        ) AS employee
        WHERE employee->>'id' = credentials.employee_invite_id
      )
      OR (
        jsonb_typeof(p_payload->'employeeInvitations') = 'object'
        AND (p_payload->'employeeInvitations' ? credentials.employee_invite_id)
      )
    );

  RETURN v_pin_status;
END;
$function$;

REVOKE ALL ON FUNCTION public.atlas_sync_employee_pin_markers(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.atlas_sync_employee_pin_markers(uuid, jsonb) TO authenticated, service_role;

-- Save Admin payloads without ever accepting PIN hashes from the browser.
-- Preserve only server-backed boolean presence markers and remove credentials
-- for employees/invitations that have actually been deleted.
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
  v_payload jsonb;
  v_pin_status jsonb;
BEGIN
  IF p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object' THEN
    RAISE EXCEPTION 'Payload must be a JSON object' USING ERRCODE = '22023';
  END IF;
  IF p_expected_revision < 0 THEN
    RAISE EXCEPTION 'Expected revision must be non-negative' USING ERRCODE = '22023';
  END IF;

  v_payload := p_payload - 'employeePinHashes';

  IF p_expected_revision = 0 THEN
    INSERT INTO public.restaurant_app_state (
      restaurant_id, payload, revision, updated_by, source_client_id, updated_at
    )
    VALUES (
      p_restaurant_id,
      jsonb_set(v_payload, '{employeePinHashes}', '{}'::jsonb, true),
      1, (SELECT auth.uid()), p_source_client_id, now()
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

  -- Serialize against PIN registration/reset/change before deriving the status markers.
  SELECT * INTO v_state
  FROM public.restaurant_app_state
  WHERE restaurant_id = p_restaurant_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Restaurant state is not available' USING ERRCODE = 'P0002';
  END IF;
  IF v_state.revision <> p_expected_revision THEN
    RETURN jsonb_build_object(
      'saved', false, 'conflict', true, 'revision', v_state.revision,
      'payload', v_state.payload, 'updated_at', v_state.updated_at
    );
  END IF;

  -- The privileged helper returns only presence markers and removes credentials
  -- for employees that were deleted from the Admin payload.
  v_pin_status := public.atlas_sync_employee_pin_markers(p_restaurant_id, p_payload);

  UPDATE public.restaurant_app_state
  SET payload = jsonb_set(v_payload, '{employeePinHashes}', v_pin_status, true),
      revision = revision + 1,
      updated_by = (SELECT auth.uid()),
      source_client_id = p_source_client_id,
      updated_at = now()
  WHERE restaurant_id = p_restaurant_id
    AND revision = p_expected_revision
  RETURNING * INTO v_state;

  IF FOUND THEN
    DELETE FROM public.restaurant_employee_pin_credentials AS credentials
    WHERE credentials.restaurant_id = p_restaurant_id
      AND NOT (
        EXISTS (
          SELECT 1
          FROM jsonb_array_elements(
            CASE WHEN jsonb_typeof(p_payload->'employees') = 'array'
              THEN p_payload->'employees' ELSE '[]'::jsonb END
          ) AS employee
          WHERE employee->>'id' = credentials.employee_invite_id
        )
        OR (
          jsonb_typeof(p_payload->'employeeInvitations') = 'object'
          AND (p_payload->'employeeInvitations' ? credentials.employee_invite_id)
        )
      );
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

-- Register the first employee PIN. The unique constraint makes duplicate PIN
-- checks race-safe across concurrent PADs.
CREATE OR REPLACE FUNCTION public.atlas_register_employee_pin_service(
  p_restaurant_id uuid,
  p_invite_id text,
  p_pin_hash text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_state public.restaurant_app_state%ROWTYPE;
  v_existing text;
  v_invitation jsonb;
BEGIN
  IF p_pin_hash !~ '^[a-f0-9]{64}$' OR p_invite_id !~ '^[A-Za-z0-9_-]{6,80}$' THEN
    RAISE EXCEPTION 'EMPLOYEE_PIN_INVALID' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_state
  FROM public.restaurant_app_state
  WHERE restaurant_id = p_restaurant_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'RESTAURANT_STATE_NOT_FOUND' USING ERRCODE = 'P0002'; END IF;

  v_invitation := v_state.payload->'employeeInvitations'->p_invite_id;
  IF jsonb_typeof(v_invitation) IS DISTINCT FROM 'object'
     OR v_invitation->>'type' <> 'atlas-employee-demo'
     OR v_invitation->>'inviteId' <> p_invite_id
     OR jsonb_typeof(v_invitation->'employee') <> 'object' THEN
    RAISE EXCEPTION 'EMPLOYEE_INVITATION_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;

  SELECT pin_hash INTO v_existing
  FROM public.restaurant_employee_pin_credentials
  WHERE restaurant_id = p_restaurant_id AND employee_invite_id = p_invite_id
  FOR UPDATE;

  IF FOUND THEN
    IF v_existing <> p_pin_hash THEN RAISE EXCEPTION 'EMPLOYEE_PIN_ALREADY_SET' USING ERRCODE = 'P0001'; END IF;
    RETURN jsonb_build_object('saved', true, 'revision', v_state.revision, 'already_registered', true);
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.restaurant_employee_pin_credentials
    WHERE restaurant_id = p_restaurant_id AND pin_hash = p_pin_hash
      AND employee_invite_id <> p_invite_id
  ) THEN
    RAISE EXCEPTION 'EMPLOYEE_PIN_ALREADY_USED' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.restaurant_employee_pin_credentials (restaurant_id, employee_invite_id, pin_hash)
  VALUES (p_restaurant_id, p_invite_id, p_pin_hash);

  UPDATE public.restaurant_app_state
  SET payload = jsonb_set(
        COALESCE(payload, '{}'::jsonb),
        '{employeePinHashes}',
        COALESCE(payload->'employeePinHashes', '{}'::jsonb) || jsonb_build_object(p_invite_id, true),
        true
      ),
      revision = revision + 1,
      updated_at = now()
  WHERE restaurant_id = p_restaurant_id
  RETURNING * INTO v_state;

  RETURN jsonb_build_object('saved', true, 'revision', v_state.revision);
EXCEPTION
  WHEN unique_violation THEN
    RAISE EXCEPTION 'EMPLOYEE_PIN_ALREADY_USED' USING ERRCODE = '23505';
END;
$function$;

-- Change a PIN atomically, update its reset generation, and invalidate old sessions.
CREATE OR REPLACE FUNCTION public.atlas_change_employee_pin_service(
  p_restaurant_id uuid,
  p_invite_id text,
  p_current_hash text,
  p_new_hash text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_state public.restaurant_app_state%ROWTYPE;
  v_existing text;
  v_invitation jsonb;
  v_timestamp timestamptz := now();
BEGIN
  IF p_current_hash !~ '^[a-f0-9]{64}$' OR p_new_hash !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'EMPLOYEE_PIN_INVALID' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_state
  FROM public.restaurant_app_state
  WHERE restaurant_id = p_restaurant_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'RESTAURANT_STATE_NOT_FOUND' USING ERRCODE = 'P0002'; END IF;

  SELECT pin_hash INTO v_existing
  FROM public.restaurant_employee_pin_credentials
  WHERE restaurant_id = p_restaurant_id AND employee_invite_id = p_invite_id
  FOR UPDATE;
  IF NOT FOUND OR v_existing <> p_current_hash THEN
    RAISE EXCEPTION 'EMPLOYEE_PIN_OLD_CODE_MISMATCH' USING ERRCODE = 'P0001';
  END IF;

  v_invitation := v_state.payload->'employeeInvitations'->p_invite_id;
  IF jsonb_typeof(v_invitation) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'EMPLOYEE_INVITATION_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.restaurant_employee_pin_credentials
    WHERE restaurant_id = p_restaurant_id AND pin_hash = p_new_hash
      AND employee_invite_id <> p_invite_id
  ) THEN
    RAISE EXCEPTION 'EMPLOYEE_PIN_ALREADY_USED' USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.restaurant_employee_pin_credentials
  SET pin_hash = p_new_hash, updated_at = v_timestamp
  WHERE restaurant_id = p_restaurant_id AND employee_invite_id = p_invite_id;

  v_invitation := jsonb_set(v_invitation, '{pinResetAt}', to_jsonb(v_timestamp::text), true);
  UPDATE public.restaurant_app_state
  SET payload = jsonb_set(
        jsonb_set(COALESCE(payload, '{}'::jsonb), ARRAY['employeeInvitations', p_invite_id], v_invitation, true),
        '{employeePinHashes}',
        COALESCE(payload->'employeePinHashes', '{}'::jsonb) || jsonb_build_object(p_invite_id, true),
        true
      ),
      revision = revision + 1,
      updated_at = v_timestamp
  WHERE restaurant_id = p_restaurant_id
  RETURNING * INTO v_state;

  RETURN jsonb_build_object('saved', true, 'revision', v_state.revision, 'pin_reset_at', v_timestamp);
EXCEPTION
  WHEN unique_violation THEN
    RAISE EXCEPTION 'EMPLOYEE_PIN_ALREADY_USED' USING ERRCODE = '23505';
END;
$function$;

-- Admin reset: remove the credential and rotate the invitation generation.
CREATE OR REPLACE FUNCTION public.atlas_reset_employee_pin_service(
  p_restaurant_id uuid,
  p_invite_id text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_state public.restaurant_app_state%ROWTYPE;
  v_invitation jsonb;
  v_timestamp timestamptz := now();
BEGIN
  SELECT * INTO v_state
  FROM public.restaurant_app_state
  WHERE restaurant_id = p_restaurant_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'RESTAURANT_STATE_NOT_FOUND' USING ERRCODE = 'P0002'; END IF;

  v_invitation := v_state.payload->'employeeInvitations'->p_invite_id;
  IF jsonb_typeof(v_invitation) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'EMPLOYEE_INVITATION_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;

  DELETE FROM public.restaurant_employee_pin_credentials
  WHERE restaurant_id = p_restaurant_id AND employee_invite_id = p_invite_id;

  v_invitation := jsonb_set(v_invitation, '{pinResetAt}', to_jsonb(v_timestamp::text), true);
  UPDATE public.restaurant_app_state
  SET payload = jsonb_set(
        jsonb_set(COALESCE(payload, '{}'::jsonb), ARRAY['employeeInvitations', p_invite_id], v_invitation, true),
        '{employeePinHashes}',
        COALESCE(payload->'employeePinHashes', '{}'::jsonb) - p_invite_id,
        true
      ),
      revision = revision + 1,
      updated_at = v_timestamp
  WHERE restaurant_id = p_restaurant_id
  RETURNING * INTO v_state;

  RETURN jsonb_build_object('reset', true, 'revision', v_state.revision, 'pin_reset_at', v_timestamp);
END;
$function$;

REVOKE ALL ON FUNCTION public.atlas_register_employee_pin_service(uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.atlas_change_employee_pin_service(uuid, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.atlas_reset_employee_pin_service(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atlas_register_employee_pin_service(uuid, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.atlas_change_employee_pin_service(uuid, text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.atlas_reset_employee_pin_service(uuid, text) TO service_role;

      AND (
        EXISTS (
          SELECT 1
          FROM jsonb_array_elements(
            CASE WHEN jsonb_typeof(p_payload->'employees') = 'array'
              THEN p_payload->'employees' ELSE '[]'::jsonb END
          ) AS employee
          WHERE employee->>'id' = pin.key
        )
        OR (
          jsonb_typeof(p_payload->'employeeInvitations') = 'object'
          AND (p_payload->'employeeInvitations' ? pin.key)
        )
      )
    ON CONFLICT (restaurant_id, employee_invite_id) DO NOTHING;
  END IF;

  SELECT COALESCE(jsonb_object_agg(credentials.employee_invite_id, true), '{}'::jsonb)
  INTO v_pin_status
  FROM public.restaurant_employee_pin_credentials AS credentials
  WHERE credentials.restaurant_id = p_restaurant_id
    AND (
      EXISTS (
        SELECT 1
        FROM jsonb_array_elements(
          CASE WHEN jsonb_typeof(p_payload->'employees') = 'array'
            THEN p_payload->'employees' ELSE '[]'::jsonb END
        ) AS employee
        WHERE employee->>'id' = credentials.employee_invite_id
      )
      OR (
        jsonb_typeof(p_payload->'employeeInvitations') = 'object'
        AND (p_payload->'employeeInvitations' ? credentials.employee_invite_id)
      )
    );

  DELETE FROM public.restaurant_employee_pin_credentials AS credentials
  WHERE credentials.restaurant_id = p_restaurant_id
    AND NOT (
      EXISTS (
        SELECT 1
        FROM jsonb_array_elements(
          CASE WHEN jsonb_typeof(p_payload->'employees') = 'array'
            THEN p_payload->'employees' ELSE '[]'::jsonb END
        ) AS employee
        WHERE employee->>'id' = credentials.employee_invite_id
      )
      OR (
        jsonb_typeof(p_payload->'employeeInvitations') = 'object'
        AND (p_payload->'employeeInvitations' ? credentials.employee_invite_id)
      )
    );

  RETURN v_pin_status;
END;
$function$;

REVOKE ALL ON FUNCTION public.atlas_sync_employee_pin_markers(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.atlas_sync_employee_pin_markers(uuid, jsonb) TO authenticated, service_role;

-- Save Admin payloads without ever accepting PIN hashes from the browser.
-- Preserve only server-backed boolean presence markers and remove credentials
-- for employees/invitations that have actually been deleted.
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
  v_payload jsonb;
  v_pin_status jsonb;
BEGIN
  IF p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object' THEN
    RAISE EXCEPTION 'Payload must be a JSON object' USING ERRCODE = '22023';
  END IF;
  IF p_expected_revision < 0 THEN
    RAISE EXCEPTION 'Expected revision must be non-negative' USING ERRCODE = '22023';
  END IF;

  v_payload := p_payload - 'employeePinHashes';

  IF p_expected_revision = 0 THEN
    INSERT INTO public.restaurant_app_state (
      restaurant_id, payload, revision, updated_by, source_client_id, updated_at
    )
    VALUES (
      p_restaurant_id,
      jsonb_set(v_payload, '{employeePinHashes}', '{}'::jsonb, true),
      1, (SELECT auth.uid()), p_source_client_id, now()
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

  -- Serialize against PIN registration/reset/change before deriving the status markers.
  SELECT * INTO v_state
  FROM public.restaurant_app_state
  WHERE restaurant_id = p_restaurant_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Restaurant state is not available' USING ERRCODE = 'P0002';
  END IF;
  IF v_state.revision <> p_expected_revision THEN
    RETURN jsonb_build_object(
      'saved', false, 'conflict', true, 'revision', v_state.revision,
      'payload', v_state.payload, 'updated_at', v_state.updated_at
    );
  END IF;

  -- The privileged helper returns only presence markers and removes credentials
  -- for employees that were deleted from the Admin payload.
  v_pin_status := public.atlas_sync_employee_pin_markers(p_restaurant_id, p_payload);

  UPDATE public.restaurant_app_state
  SET payload = jsonb_set(v_payload, '{employeePinHashes}', v_pin_status, true),
      revision = revision + 1,
      updated_by = (SELECT auth.uid()),
      source_client_id = p_source_client_id,
      updated_at = now()
  WHERE restaurant_id = p_restaurant_id
    AND revision = p_expected_revision
  RETURNING * INTO v_state;

  IF FOUND THEN
    DELETE FROM public.restaurant_employee_pin_credentials AS credentials
    WHERE credentials.restaurant_id = p_restaurant_id
      AND NOT (
        EXISTS (
          SELECT 1
          FROM jsonb_array_elements(
            CASE WHEN jsonb_typeof(p_payload->'employees') = 'array'
              THEN p_payload->'employees' ELSE '[]'::jsonb END
          ) AS employee
          WHERE employee->>'id' = credentials.employee_invite_id
        )
        OR (
          jsonb_typeof(p_payload->'employeeInvitations') = 'object'
          AND (p_payload->'employeeInvitations' ? credentials.employee_invite_id)
        )
      );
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

-- Register the first employee PIN. The unique constraint makes duplicate PIN
-- checks race-safe across concurrent PADs.
CREATE OR REPLACE FUNCTION public.atlas_register_employee_pin_service(
  p_restaurant_id uuid,
  p_invite_id text,
  p_pin_hash text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_state public.restaurant_app_state%ROWTYPE;
  v_existing text;
  v_invitation jsonb;
BEGIN
  IF p_pin_hash !~ '^[a-f0-9]{64}$' OR p_invite_id !~ '^[A-Za-z0-9_-]{6,80}$' THEN
    RAISE EXCEPTION 'EMPLOYEE_PIN_INVALID' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_state
  FROM public.restaurant_app_state
  WHERE restaurant_id = p_restaurant_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'RESTAURANT_STATE_NOT_FOUND' USING ERRCODE = 'P0002'; END IF;

  v_invitation := v_state.payload->'employeeInvitations'->p_invite_id;
  IF jsonb_typeof(v_invitation) IS DISTINCT FROM 'object'
     OR v_invitation->>'type' <> 'atlas-employee-demo'
     OR v_invitation->>'inviteId' <> p_invite_id
     OR jsonb_typeof(v_invitation->'employee') <> 'object' THEN
    RAISE EXCEPTION 'EMPLOYEE_INVITATION_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;

  SELECT pin_hash INTO v_existing
  FROM public.restaurant_employee_pin_credentials
  WHERE restaurant_id = p_restaurant_id AND employee_invite_id = p_invite_id
  FOR UPDATE;

  IF FOUND THEN
    IF v_existing <> p_pin_hash THEN RAISE EXCEPTION 'EMPLOYEE_PIN_ALREADY_SET' USING ERRCODE = 'P0001'; END IF;
    RETURN jsonb_build_object('saved', true, 'revision', v_state.revision, 'already_registered', true);
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.restaurant_employee_pin_credentials
    WHERE restaurant_id = p_restaurant_id AND pin_hash = p_pin_hash
      AND employee_invite_id <> p_invite_id
  ) THEN
    RAISE EXCEPTION 'EMPLOYEE_PIN_ALREADY_USED' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.restaurant_employee_pin_credentials (restaurant_id, employee_invite_id, pin_hash)
  VALUES (p_restaurant_id, p_invite_id, p_pin_hash);

  UPDATE public.restaurant_app_state
  SET payload = jsonb_set(
        COALESCE(payload, '{}'::jsonb),
        '{employeePinHashes}',
        COALESCE(payload->'employeePinHashes', '{}'::jsonb) || jsonb_build_object(p_invite_id, true),
        true
      ),
      revision = revision + 1,
      updated_at = now()
  WHERE restaurant_id = p_restaurant_id
  RETURNING * INTO v_state;

  RETURN jsonb_build_object('saved', true, 'revision', v_state.revision);
EXCEPTION
  WHEN unique_violation THEN
    RAISE EXCEPTION 'EMPLOYEE_PIN_ALREADY_USED' USING ERRCODE = '23505';
END;
$function$;

-- Change a PIN atomically, update its reset generation, and invalidate old sessions.
CREATE OR REPLACE FUNCTION public.atlas_change_employee_pin_service(
  p_restaurant_id uuid,
  p_invite_id text,
  p_current_hash text,
  p_new_hash text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_state public.restaurant_app_state%ROWTYPE;
  v_existing text;
  v_invitation jsonb;
  v_timestamp timestamptz := now();
BEGIN
  IF p_current_hash !~ '^[a-f0-9]{64}$' OR p_new_hash !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'EMPLOYEE_PIN_INVALID' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_state
  FROM public.restaurant_app_state
  WHERE restaurant_id = p_restaurant_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'RESTAURANT_STATE_NOT_FOUND' USING ERRCODE = 'P0002'; END IF;

  SELECT pin_hash INTO v_existing
  FROM public.restaurant_employee_pin_credentials
  WHERE restaurant_id = p_restaurant_id AND employee_invite_id = p_invite_id
  FOR UPDATE;
  IF NOT FOUND OR v_existing <> p_current_hash THEN
    RAISE EXCEPTION 'EMPLOYEE_PIN_OLD_CODE_MISMATCH' USING ERRCODE = 'P0001';
  END IF;

  v_invitation := v_state.payload->'employeeInvitations'->p_invite_id;
  IF jsonb_typeof(v_invitation) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'EMPLOYEE_INVITATION_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.restaurant_employee_pin_credentials
    WHERE restaurant_id = p_restaurant_id AND pin_hash = p_new_hash
      AND employee_invite_id <> p_invite_id
  ) THEN
    RAISE EXCEPTION 'EMPLOYEE_PIN_ALREADY_USED' USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.restaurant_employee_pin_credentials
  SET pin_hash = p_new_hash, updated_at = v_timestamp
  WHERE restaurant_id = p_restaurant_id AND employee_invite_id = p_invite_id;

  v_invitation := jsonb_set(v_invitation, '{pinResetAt}', to_jsonb(v_timestamp::text), true);
  UPDATE public.restaurant_app_state
  SET payload = jsonb_set(
        jsonb_set(COALESCE(payload, '{}'::jsonb), ARRAY['employeeInvitations', p_invite_id], v_invitation, true),
        '{employeePinHashes}',
        COALESCE(payload->'employeePinHashes', '{}'::jsonb) || jsonb_build_object(p_invite_id, true),
        true
      ),
      revision = revision + 1,
      updated_at = v_timestamp
  WHERE restaurant_id = p_restaurant_id
  RETURNING * INTO v_state;

  RETURN jsonb_build_object('saved', true, 'revision', v_state.revision, 'pin_reset_at', v_timestamp);
EXCEPTION
  WHEN unique_violation THEN
    RAISE EXCEPTION 'EMPLOYEE_PIN_ALREADY_USED' USING ERRCODE = '23505';
END;
$function$;

-- Admin reset: remove the credential and rotate the invitation generation.
CREATE OR REPLACE FUNCTION public.atlas_reset_employee_pin_service(
  p_restaurant_id uuid,
  p_invite_id text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_state public.restaurant_app_state%ROWTYPE;
  v_invitation jsonb;
  v_timestamp timestamptz := now();
BEGIN
  SELECT * INTO v_state
  FROM public.restaurant_app_state
  WHERE restaurant_id = p_restaurant_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'RESTAURANT_STATE_NOT_FOUND' USING ERRCODE = 'P0002'; END IF;

  v_invitation := v_state.payload->'employeeInvitations'->p_invite_id;
  IF jsonb_typeof(v_invitation) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'EMPLOYEE_INVITATION_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;

  DELETE FROM public.restaurant_employee_pin_credentials
  WHERE restaurant_id = p_restaurant_id AND employee_invite_id = p_invite_id;

  v_invitation := jsonb_set(v_invitation, '{pinResetAt}', to_jsonb(v_timestamp::text), true);
  UPDATE public.restaurant_app_state
  SET payload = jsonb_set(
        jsonb_set(COALESCE(payload, '{}'::jsonb), ARRAY['employeeInvitations', p_invite_id], v_invitation, true),
        '{employeePinHashes}',
        COALESCE(payload->'employeePinHashes', '{}'::jsonb) - p_invite_id,
        true
      ),
      revision = revision + 1,
      updated_at = v_timestamp
  WHERE restaurant_id = p_restaurant_id
  RETURNING * INTO v_state;

  RETURN jsonb_build_object('reset', true, 'revision', v_state.revision, 'pin_reset_at', v_timestamp);
END;
$function$;

REVOKE ALL ON FUNCTION public.atlas_register_employee_pin_service(uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.atlas_change_employee_pin_service(uuid, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.atlas_reset_employee_pin_service(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atlas_register_employee_pin_service(uuid, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.atlas_change_employee_pin_service(uuid, text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.atlas_reset_employee_pin_service(uuid, text) TO service_role;
