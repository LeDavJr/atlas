-- Durable, server-only rate limits for employee, kiosk, and manager PIN checks.
-- Attempt keys are HMACs of the request scope and IP address; raw IPs are not stored.

CREATE TABLE IF NOT EXISTS public.employee_pad_pin_rate_limits (
  attempt_key text PRIMARY KEY CHECK (attempt_key ~ '^[a-f0-9]{64}$'),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  window_started_at timestamptz NOT NULL DEFAULT now(),
  blocked_until timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS employee_pad_pin_rate_limits_updated_at_idx
  ON public.employee_pad_pin_rate_limits (updated_at);

ALTER TABLE public.employee_pad_pin_rate_limits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.employee_pad_pin_rate_limits FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.employee_pad_pin_rate_limits TO service_role;

CREATE OR REPLACE FUNCTION public.atlas_update_employee_pad_pin_rate_limit(
  p_attempt_key text,
  p_action text,
  p_max_attempts integer DEFAULT 8,
  p_window_seconds integer DEFAULT 900
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_now timestamptz := clock_timestamp();
  v_limit public.employee_pad_pin_rate_limits%ROWTYPE;
BEGIN
  IF p_attempt_key IS NULL OR p_attempt_key !~ '^[a-f0-9]{64}

  IF p_action = 'success' THEN
    DELETE FROM public.employee_pad_pin_rate_limits WHERE attempt_key = p_attempt_key;
    RETURN jsonb_build_object('allowed', true, 'attempts', 0);
  END IF;

  IF p_action = 'check' THEN
    SELECT * INTO v_limit
    FROM public.employee_pad_pin_rate_limits
    WHERE attempt_key = p_attempt_key
    FOR UPDATE;

    IF NOT FOUND THEN
      RETURN jsonb_build_object('allowed', true, 'attempts', 0);
    END IF;

    IF v_limit.window_started_at <= v_now - make_interval(secs => p_window_seconds::double precision) THEN
      DELETE FROM public.employee_pad_pin_rate_limits WHERE attempt_key = p_attempt_key;
      RETURN jsonb_build_object('allowed', true, 'attempts', 0);
    END IF;

    IF (v_limit.blocked_until IS NOT NULL AND v_limit.blocked_until > v_now)
       OR v_limit.attempts >= p_max_attempts THEN
      RETURN jsonb_build_object(
        'allowed', false,
        'attempts', v_limit.attempts,
        'retry_after_seconds', GREATEST(1, CEIL(EXTRACT(EPOCH FROM (COALESCE(v_limit.blocked_until, v_limit.window_started_at + make_interval(secs => p_window_seconds::double precision)) - v_now)))::integer)
      );
    END IF;

    RETURN jsonb_build_object('allowed', true, 'attempts', v_limit.attempts);
  END IF;

  INSERT INTO public.employee_pad_pin_rate_limits (
    attempt_key, attempts, window_started_at, blocked_until, updated_at
  )
  VALUES (p_attempt_key, 1, v_now, NULL, v_now)
  ON CONFLICT (attempt_key) DO UPDATE
  SET attempts = CASE
        WHEN employee_pad_pin_rate_limits.window_started_at <= v_now - make_interval(secs => p_window_seconds::double precision)
          THEN 1
        ELSE employee_pad_pin_rate_limits.attempts + 1
      END,
      window_started_at = CASE
        WHEN employee_pad_pin_rate_limits.window_started_at <= v_now - make_interval(secs => p_window_seconds::double precision)
          THEN v_now
        ELSE employee_pad_pin_rate_limits.window_started_at
      END,
      blocked_until = CASE
        WHEN (
          CASE
            WHEN employee_pad_pin_rate_limits.window_started_at <= v_now - make_interval(secs => p_window_seconds::double precision)
              THEN 1
            ELSE employee_pad_pin_rate_limits.attempts + 1
          END
        ) >= p_max_attempts
          THEN (CASE
            WHEN employee_pad_pin_rate_limits.window_started_at <= v_now - make_interval(secs => p_window_seconds::double precision)
              THEN v_now
            ELSE employee_pad_pin_rate_limits.window_started_at
          END) + make_interval(secs => p_window_seconds::double precision)
        ELSE NULL
      END,
      updated_at = v_now
  RETURNING * INTO v_limit;

  DELETE FROM public.employee_pad_pin_rate_limits
  WHERE updated_at < v_now - interval '7 days'
    AND attempt_key <> p_attempt_key;

  RETURN jsonb_build_object(
    'allowed', v_limit.attempts < p_max_attempts,
    'attempts', v_limit.attempts,
    'retry_after_seconds', CASE
      WHEN v_limit.blocked_until IS NOT NULL
        THEN GREATEST(1, CEIL(EXTRACT(EPOCH FROM (v_limit.blocked_until - v_now)))::integer)
      ELSE 0
    END
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.atlas_update_employee_pad_pin_rate_limit(text, text, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atlas_update_employee_pad_pin_rate_limit(text, text, integer, integer) TO service_role;

     OR p_action IS NULL OR p_action NOT IN ('check','failure','success')
     OR p_max_attempts IS NULL OR p_max_attempts < 1 OR p_max_attempts > 100
     OR p_window_seconds IS NULL OR p_window_seconds < 1 OR p_window_seconds > 86400 THEN
    RAISE EXCEPTION 'Invalid PIN rate-limit request' USING ERRCODE = '22023';
  END IF;

  IF p_action = 'success' THEN
    DELETE FROM public.employee_pad_pin_rate_limits WHERE attempt_key = p_attempt_key;
    RETURN jsonb_build_object('allowed', true, 'attempts', 0);
  END IF;

  IF p_action = 'check' THEN
    SELECT * INTO v_limit
    FROM public.employee_pad_pin_rate_limits
    WHERE attempt_key = p_attempt_key
    FOR UPDATE;

    IF NOT FOUND THEN
      RETURN jsonb_build_object('allowed', true, 'attempts', 0);
    END IF;

    IF v_limit.window_started_at <= v_now - make_interval(secs => p_window_seconds::double precision) THEN
      DELETE FROM public.employee_pad_pin_rate_limits WHERE attempt_key = p_attempt_key;
      RETURN jsonb_build_object('allowed', true, 'attempts', 0);
    END IF;

    IF (v_limit.blocked_until IS NOT NULL AND v_limit.blocked_until > v_now)
       OR v_limit.attempts >= p_max_attempts THEN
      RETURN jsonb_build_object(
        'allowed', false,
        'attempts', v_limit.attempts,
        'retry_after_seconds', GREATEST(1, CEIL(EXTRACT(EPOCH FROM (COALESCE(v_limit.blocked_until, v_limit.window_started_at + make_interval(secs => p_window_seconds::double precision)) - v_now)))::integer)
      );
    END IF;

    RETURN jsonb_build_object('allowed', true, 'attempts', v_limit.attempts);
  END IF;

  INSERT INTO public.employee_pad_pin_rate_limits (
    attempt_key, attempts, window_started_at, blocked_until, updated_at
  )
  VALUES (p_attempt_key, 1, v_now, NULL, v_now)
  ON CONFLICT (attempt_key) DO UPDATE
  SET attempts = CASE
        WHEN employee_pad_pin_rate_limits.window_started_at <= v_now - make_interval(secs => p_window_seconds::double precision)
          THEN 1
        ELSE employee_pad_pin_rate_limits.attempts + 1
      END,
      window_started_at = CASE
        WHEN employee_pad_pin_rate_limits.window_started_at <= v_now - make_interval(secs => p_window_seconds::double precision)
          THEN v_now
        ELSE employee_pad_pin_rate_limits.window_started_at
      END,
      blocked_until = CASE
        WHEN (
          CASE
            WHEN employee_pad_pin_rate_limits.window_started_at <= v_now - make_interval(secs => p_window_seconds::double precision)
              THEN 1
            ELSE employee_pad_pin_rate_limits.attempts + 1
          END
        ) >= p_max_attempts
          THEN (CASE
            WHEN employee_pad_pin_rate_limits.window_started_at <= v_now - make_interval(secs => p_window_seconds::double precision)
              THEN v_now
            ELSE employee_pad_pin_rate_limits.window_started_at
          END) + make_interval(secs => p_window_seconds::double precision)
        ELSE NULL
      END,
      updated_at = v_now
  RETURNING * INTO v_limit;

  DELETE FROM public.employee_pad_pin_rate_limits
  WHERE updated_at < v_now - interval '7 days'
    AND attempt_key <> p_attempt_key;

  RETURN jsonb_build_object(
    'allowed', v_limit.attempts < p_max_attempts,
    'attempts', v_limit.attempts,
    'retry_after_seconds', CASE
      WHEN v_limit.blocked_until IS NOT NULL
        THEN GREATEST(1, CEIL(EXTRACT(EPOCH FROM (v_limit.blocked_until - v_now)))::integer)
      ELSE 0
    END
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.atlas_update_employee_pad_pin_rate_limit(text, text, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atlas_update_employee_pad_pin_rate_limit(text, text, integer, integer) TO service_role;
