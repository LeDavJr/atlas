CREATE TABLE IF NOT EXISTS public.atlas_edge_rate_limits (
  key_hash text PRIMARY KEY CHECK (key_hash ~ '^[a-f0-9]{64}$'),
  window_started_at timestamptz NOT NULL DEFAULT now(),
  request_count integer NOT NULL DEFAULT 0 CHECK (request_count >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS atlas_edge_rate_limits_updated_at_idx
  ON public.atlas_edge_rate_limits (updated_at);

ALTER TABLE public.atlas_edge_rate_limits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.atlas_edge_rate_limits FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.atlas_edge_rate_limits TO service_role;

CREATE OR REPLACE FUNCTION public.atlas_consume_edge_rate_limit(
  p_key_hash text,
  p_limit integer,
  p_window_seconds integer
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_count integer;
  v_now timestamptz := pg_catalog.now();
BEGIN
  IF p_key_hash IS NULL OR p_key_hash !~ '^[a-f0-9]{64}$'
    OR p_limit IS NULL OR p_limit < 1 OR p_limit > 10000
    OR p_window_seconds IS NULL OR p_window_seconds < 1 OR p_window_seconds > 86400
  THEN
    RAISE EXCEPTION 'Invalid rate limit parameters' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.atlas_edge_rate_limits AS existing (
    key_hash, window_started_at, request_count, updated_at
  )
  VALUES (p_key_hash, v_now, 1, v_now)
  ON CONFLICT (key_hash) DO UPDATE
  SET
    window_started_at = CASE
      WHEN existing.window_started_at <= v_now - pg_catalog.make_interval(secs => p_window_seconds)
        THEN v_now
      ELSE existing.window_started_at
    END,
    request_count = CASE
      WHEN existing.window_started_at <= v_now - pg_catalog.make_interval(secs => p_window_seconds)
        THEN 1
      ELSE existing.request_count + 1
    END,
    updated_at = v_now
  RETURNING request_count INTO v_count;

  -- Opportunistic bounded-lifetime cleanup; rate-limit keys contain hashes, not raw IPs.
  IF pg_catalog.random() < 0.01 THEN
    DELETE FROM public.atlas_edge_rate_limits
    WHERE updated_at < v_now - interval '2 days';
  END IF;

  RETURN v_count <= p_limit;
END;
$function$;

REVOKE ALL ON FUNCTION public.atlas_consume_edge_rate_limit(text, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atlas_consume_edge_rate_limit(text, integer, integer) TO service_role;
