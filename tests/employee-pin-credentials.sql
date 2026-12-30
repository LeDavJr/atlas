\set ON_ERROR_STOP on

DO $$ BEGIN CREATE ROLE anon; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE ROLE authenticated; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE ROLE service_role BYPASSRLS; EXCEPTION WHEN duplicate_object THEN ALTER ROLE service_role BYPASSRLS; END $$;
CREATE SCHEMA IF NOT EXISTS auth;
CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $fn$
  SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid
$fn$;
CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $fn$
  SELECT NULLIF(current_setting('request.jwt.claim.role', true), '')
$fn$;
GRANT USAGE ON SCHEMA auth TO service_role, authenticated;
GRANT EXECUTE ON FUNCTION auth.uid() TO service_role, authenticated;
GRANT EXECUTE ON FUNCTION auth.role() TO service_role, authenticated;

CREATE TABLE public.restaurants (id uuid PRIMARY KEY);
CREATE TABLE public.restaurant_members (
  restaurant_id uuid NOT NULL,
  user_id uuid NOT NULL,
  roles text[] NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'active'
);
CREATE TABLE public.restaurant_app_state (
  restaurant_id uuid PRIMARY KEY REFERENCES public.restaurants(id) ON DELETE CASCADE,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  revision bigint NOT NULL DEFAULT 0,
  updated_by uuid,
  source_client_id uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.restaurants, public.restaurant_app_state TO service_role;
GRANT SELECT ON public.restaurant_app_state TO authenticated;

INSERT INTO public.restaurants(id) VALUES
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'),
  ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb');

INSERT INTO public.restaurant_app_state(restaurant_id,payload,revision)
VALUES (
  'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
  jsonb_build_object(
    'employees', jsonb_build_array(
      jsonb_build_object('id','employee-a-000001'),
      jsonb_build_object('id','employee-b-000002')
    ),
    'employeeInvitations', jsonb_build_object(
      'employee-a-000001', jsonb_build_object('type','atlas-employee-demo','version',1,'inviteId','employee-a-000001','employee',jsonb_build_object('firstName','A')),
      'employee-b-000002', jsonb_build_object('type','atlas-employee-demo','version',1,'inviteId','employee-b-000002','employee',jsonb_build_object('firstName','B')),
      'employee-c-000003', jsonb_build_object('type','atlas-employee-demo','version',1,'inviteId','employee-c-000003','employee',jsonb_build_object('firstName','C'))
    ),
    'employeePinHashes', jsonb_build_object(
      'employee-a-000001', repeat('a',64),
      'employee-b-000002', repeat('a',64)
    )
  ),
  1
);

\ir ../supabase/migrations/20261230130000_secure_employee_pin_credentials.sql

DO $$
DECLARE
  v_payload jsonb;
  v_count integer;
BEGIN
  SELECT payload INTO v_payload FROM public.restaurant_app_state
  WHERE restaurant_id='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  IF NOT (v_payload ? 'employeePinHashes') THEN RAISE EXCEPTION 'PIN status map missing after backfill'; END IF;
  IF v_payload->'employeePinHashes'->>'employee-a-000001' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'employee A status marker missing'; END IF;
  IF v_payload->'employeePinHashes'->>'employee-b-000002' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'employee B status marker missing'; END IF;
  IF v_payload::text LIKE '%' || repeat('a',64) || '%' OR v_payload::text LIKE '%' || repeat('b',64) || '%' THEN
    RAISE EXCEPTION 'legacy PIN hash remains in restaurant_app_state';
  END IF;
  SELECT count(*) INTO v_count FROM public.restaurant_employee_pin_credentials
  WHERE restaurant_id='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  IF v_count <> 2 THEN RAISE EXCEPTION 'expected two backfilled credentials, got %',v_count; END IF;
  IF (SELECT count(*) FROM public.restaurant_employee_pin_credentials
      WHERE restaurant_id='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' AND pin_hash=repeat('a',64)) <> 2 THEN
    RAISE EXCEPTION 'legacy duplicate PIN credentials were not preserved';
  END IF;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.restaurant_employee_pin_credentials'::regclass) THEN
    RAISE EXCEPTION 'credential table RLS is not enabled';
  END IF;
  IF has_table_privilege('anon','public.restaurant_employee_pin_credentials','SELECT')
     OR has_table_privilege('authenticated','public.restaurant_employee_pin_credentials','SELECT') THEN
    RAISE EXCEPTION 'client roles can read protected PIN credentials';
  END IF;
  IF has_function_privilege('anon','public.atlas_register_employee_pin_service(uuid,text,text)','EXECUTE')
     OR has_function_privilege('authenticated','public.atlas_register_employee_pin_service(uuid,text,text)','EXECUTE') THEN
    RAISE EXCEPTION 'client roles can execute privileged PIN registration';
  END IF;
  IF has_function_privilege('anon','public.atlas_sync_employee_pin_markers(uuid,jsonb,boolean)','EXECUTE')
     OR NOT has_function_privilege('authenticated','public.atlas_sync_employee_pin_markers(uuid,jsonb,boolean)','EXECUTE') THEN
    RAISE EXCEPTION 'Admin marker helper permissions are incorrect';
  END IF;
END $$;

-- Add an employee invitation before exercising the service-only registration RPC.
UPDATE public.restaurant_app_state
SET payload = jsonb_set(
  jsonb_set(payload,'{employees}',(payload->'employees') || jsonb_build_array(jsonb_build_object('id','employee-c-000003')),true),
  '{employeeInvitations,employee-c-000003}',
  jsonb_build_object('type','atlas-employee-demo','version',1,'inviteId','employee-c-000003','employee',jsonb_build_object('firstName','C')),
  true
)
WHERE restaurant_id='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';

UPDATE public.restaurant_app_state
SET payload = jsonb_set(
  payload,
  '{employeeInvitations,employee-d-000004}',
  jsonb_build_object('type','atlas-employee-demo','version',1,'inviteId','employee-d-000004','employee',jsonb_build_object('firstName','D')),
  true
)
WHERE restaurant_id='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';

INSERT INTO public.restaurant_members(restaurant_id,user_id,roles,status)
VALUES ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','11111111-1111-1111-1111-111111111111',ARRAY['owner'],'active');

SET ROLE authenticated;
SET request.jwt.claim.role = 'authenticated';
SET request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
DO $test$
DECLARE v_status jsonb;
BEGIN
  v_status := public.atlas_sync_employee_pin_markers(
    'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
    (SELECT payload FROM public.restaurant_app_state WHERE restaurant_id='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa')
  );
  IF v_status->>'employee-a-000001' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'authorized owner could not read non-sensitive PIN status';
  END IF;
END $test$;

SET request.jwt.claim.sub = '22222222-2222-2222-2222-222222222222';
DO $test$
BEGIN
  BEGIN
    PERFORM public.atlas_sync_employee_pin_markers(
      'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
      '{}'::jsonb
    );
    RAISE EXCEPTION 'non-member unexpectedly accessed PIN marker helper';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $test$;
RESET ROLE;

SET ROLE service_role;
SET request.jwt.claim.role = 'service_role';

DO $test$
DECLARE
  v_result jsonb;
  v_revision bigint;
  v_payload jsonb;
  v_hash text;
BEGIN
  v_result := public.atlas_register_employee_pin_service(
    'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','employee-c-000003',repeat('c',64)
  );
  IF (v_result->>'saved')::boolean IS NOT TRUE THEN RAISE EXCEPTION 'PIN registration did not save'; END IF;

  BEGIN
    PERFORM public.atlas_register_employee_pin_service(
      'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','employee-d-000004',repeat('c',64)
    );
    RAISE EXCEPTION 'duplicate PIN registration unexpectedly succeeded';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN NULL;
  END;

  v_result := public.atlas_change_employee_pin_service(
    'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','employee-a-000001',repeat('a',64),repeat('d',64)
  );
  IF (v_result->>'saved')::boolean IS NOT TRUE OR COALESCE(v_result->>'pin_reset_at','')='' THEN
    RAISE EXCEPTION 'PIN change did not rotate reset generation';
  END IF;
  SELECT pin_hash INTO v_hash FROM public.restaurant_employee_pin_credentials
  WHERE restaurant_id='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' AND employee_invite_id='employee-a-000001';
  IF v_hash <> repeat('d',64) THEN RAISE EXCEPTION 'PIN change did not update protected credential'; END IF;

  v_result := public.atlas_reset_employee_pin_service(
    'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','employee-b-000002'
  );
  IF (v_result->>'reset')::boolean IS NOT TRUE THEN RAISE EXCEPTION 'PIN reset did not succeed'; END IF;
  IF EXISTS (SELECT 1 FROM public.restaurant_employee_pin_credentials
    WHERE restaurant_id='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' AND employee_invite_id='employee-b-000002') THEN
    RAISE EXCEPTION 'reset did not remove the credential';
  END IF;

  SELECT revision INTO v_revision FROM public.restaurant_app_state
  WHERE restaurant_id='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  SELECT payload INTO v_payload FROM public.restaurant_app_state
  WHERE restaurant_id='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';

  -- A client-supplied fake hash is ignored; the function reconstructs markers
  -- from protected credentials and deletes a credential when its employee is removed.
  v_payload := jsonb_set(v_payload,'{employees}',jsonb_build_array(jsonb_build_object('id','employee-a-000001')),true);
  v_payload := jsonb_set(v_payload,'{employeeInvitations}',jsonb_build_object(
    'employee-a-000001', v_payload->'employeeInvitations'->'employee-a-000001'
  ),true);
  v_payload := jsonb_set(v_payload,'{employeePinHashes}',jsonb_build_object('employee-a-000001',repeat('f',64)),true);
  v_result := public.save_restaurant_app_state(
    'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',v_payload,v_revision,NULL
  );
  IF (v_result->>'saved')::boolean IS NOT TRUE THEN RAISE EXCEPTION 'safe Admin payload save failed'; END IF;
  IF v_result->'payload'->'employeePinHashes'->>'employee-a-000001' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'forged hash was not replaced by a boolean marker';
  END IF;
  IF (v_result->'payload')::text LIKE '%' || repeat('d',64) || '%' THEN
    RAISE EXCEPTION 'PIN hash leaked back into restaurant_app_state';
  END IF;
  IF EXISTS (SELECT 1 FROM public.restaurant_employee_pin_credentials
    WHERE restaurant_id='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' AND employee_invite_id='employee-c-000003') THEN
    RAISE EXCEPTION 'deleted employee credential was not cleaned up';
  END IF;

  -- First-time cloud seeding imports legacy hashes once into the protected table.
  v_result := public.save_restaurant_app_state(
    'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
    jsonb_build_object(
      'employees', jsonb_build_array(jsonb_build_object('id','employee-e-000005')),
      'employeeInvitations', jsonb_build_object(
        'employee-e-000005', jsonb_build_object('type','atlas-employee-demo','version',1,'inviteId','employee-e-000005','employee',jsonb_build_object('firstName','E'))
      ),
      'employeePinHashes', jsonb_build_object('employee-e-000005',repeat('e',64))
    ),
    0,
    NULL
  );
  IF (v_result->>'saved')::boolean IS NOT TRUE
     OR v_result->'payload'->'employeePinHashes'->>'employee-e-000005' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'legacy PIN hash was not safely imported on initial cloud seed';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.restaurant_employee_pin_credentials
    WHERE restaurant_id='bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'
      AND employee_invite_id='employee-e-000005' AND pin_hash=repeat('e',64)) THEN
    RAISE EXCEPTION 'initial cloud seed did not preserve protected PIN credential';
  END IF;
END $test$;

RESET ROLE;
SELECT 'PASS: employee PIN credentials migration and service RPC tests' AS result;
