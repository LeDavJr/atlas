\set ON_ERROR_STOP on

DO $$ BEGIN CREATE ROLE anon; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE ROLE authenticated; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE ROLE service_role BYPASSRLS; EXCEPTION WHEN duplicate_object THEN ALTER ROLE service_role BYPASSRLS; END $$;

\ir ../supabase/migrations/20261230150000_durable_pad_pin_rate_limits.sql

DO $test$
BEGIN
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.employee_pad_pin_rate_limits'::regclass) THEN
    RAISE EXCEPTION 'PIN rate-limit table RLS is not enabled';
  END IF;
  IF has_table_privilege('anon','public.employee_pad_pin_rate_limits','SELECT')
     OR has_table_privilege('authenticated','public.employee_pad_pin_rate_limits','SELECT') THEN
    RAISE EXCEPTION 'client roles can read PIN rate-limit records';
  END IF;
  IF has_function_privilege('anon','public.atlas_update_employee_pad_pin_rate_limit(text,text,integer,integer)','EXECUTE')
     OR has_function_privilege('authenticated','public.atlas_update_employee_pad_pin_rate_limit(text,text,integer,integer)','EXECUTE') THEN
    RAISE EXCEPTION 'client roles can execute PIN rate-limit RPC';
  END IF;
END;
$test$;

SET ROLE service_role;

DO $test$
DECLARE
  v_result jsonb;
  v_key text := repeat('a',64);
BEGIN
  v_result := public.atlas_update_employee_pad_pin_rate_limit(v_key,'check',3,60);
  IF (v_result->>'allowed')::boolean IS NOT TRUE THEN RAISE EXCEPTION 'new PIN rate-limit key should be allowed'; END IF;

  PERFORM public.atlas_update_employee_pad_pin_rate_limit(v_key,'failure',3,60);
  PERFORM public.atlas_update_employee_pad_pin_rate_limit(v_key,'failure',3,60);
  v_result := public.atlas_update_employee_pad_pin_rate_limit(v_key,'failure',3,60);
  IF (v_result->>'allowed')::boolean IS NOT FALSE THEN RAISE EXCEPTION 'third failed PIN attempt should block the key'; END IF;

  v_result := public.atlas_update_employee_pad_pin_rate_limit(v_key,'check',3,60);
  IF (v_result->>'allowed')::boolean IS NOT FALSE THEN RAISE EXCEPTION 'blocked PIN key was allowed again'; END IF;

  v_result := public.atlas_update_employee_pad_pin_rate_limit(v_key,'success',3,60);
  IF (v_result->>'allowed')::boolean IS NOT TRUE THEN RAISE EXCEPTION 'successful PIN check should clear the block'; END IF;
  v_result := public.atlas_update_employee_pad_pin_rate_limit(v_key,'check',3,60);
  IF (v_result->>'allowed')::boolean IS NOT TRUE THEN RAISE EXCEPTION 'successful PIN check did not clear attempts'; END IF;

  PERFORM public.atlas_update_employee_pad_pin_rate_limit(v_key,'failure',3,60);
  UPDATE public.employee_pad_pin_rate_limits
  SET window_started_at = now() - interval '2 minutes',
      blocked_until = now() - interval '1 minute'
  WHERE attempt_key = v_key;
  v_result := public.atlas_update_employee_pad_pin_rate_limit(v_key,'check',3,60);
  IF (v_result->>'allowed')::boolean IS NOT TRUE THEN RAISE EXCEPTION 'expired PIN rate-limit window was not reset'; END IF;
  IF EXISTS (SELECT 1 FROM public.employee_pad_pin_rate_limits WHERE attempt_key=v_key) THEN
    RAISE EXCEPTION 'expired PIN rate-limit row was not cleaned up';
  END IF;
END;
$test$;

RESET ROLE;
SELECT 'PASS: durable PAD PIN rate-limit tests' AS result;
