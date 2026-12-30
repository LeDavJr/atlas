\set ON_ERROR_STOP on
DROP TABLE IF EXISTS public.restaurant_app_state CASCADE;
CREATE TABLE public.restaurant_app_state (
  restaurant_id uuid PRIMARY KEY,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  revision bigint NOT NULL DEFAULT 0
);
\ir ../supabase/migrations/20261230170000_employee_invitation_lookup_index.sql

INSERT INTO public.restaurant_app_state (restaurant_id, payload, revision)
SELECT
  md5(i::text)::uuid,
  jsonb_build_object(
    'employeeInvitations',
    CASE WHEN i = 777
      THEN jsonb_build_object('invite_lookup_test_1234567890', jsonb_build_object(
        'type','atlas-employee-demo',
        'version',1,
        'inviteId','invite_lookup_test_1234567890',
        'employee',jsonb_build_object('id','employee-1')
      ))
      ELSE jsonb_build_object('other-invite-' || i::text, jsonb_build_object('type','other'))
    END
  ),
  1
FROM generate_series(1,1000) AS i;

DO $test$
DECLARE
  v_count integer;
  v_index_count integer;
BEGIN
  SELECT count(*) INTO v_count
  FROM public.restaurant_app_state
  WHERE payload->'employeeInvitations' @> '{"invite_lookup_test_1234567890":{}}'::jsonb;

  IF v_count <> 1 THEN
    RAISE EXCEPTION 'FAIL: targeted JSONB invitation lookup returned % rows, expected 1', v_count;
  END IF;

  SELECT count(*) INTO v_index_count
  FROM pg_indexes
  WHERE schemaname = 'public'
    AND tablename = 'restaurant_app_state'
    AND indexname = 'restaurant_app_state_employee_invitations_gin_idx';

  IF v_index_count <> 1 THEN
    RAISE EXCEPTION 'FAIL: employee invitation GIN index was not created';
  END IF;

  RAISE NOTICE 'PASS: indexed employee invitation lookup returns exactly one row';
END;
$test$;
