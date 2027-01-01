-- Restrict normalized analytics payment writes to the authenticated snapshot importer.
-- Users with analytics.cash may read the ledger and invoke the guarded importer,
-- but must not be able to forge or rewrite individual payment rows directly.

DROP POLICY IF EXISTS "analytics payments insert permitted" ON public.restaurant_analytics_payments;
DROP POLICY IF EXISTS "analytics payments update permitted" ON public.restaurant_analytics_payments;

REVOKE INSERT, UPDATE, DELETE ON TABLE public.restaurant_analytics_payments
  FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.restaurant_analytics_payments TO authenticated;

CREATE OR REPLACE FUNCTION public.atlas_analytics_sync_cash_snapshot(p_restaurant_id uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_count integer := 0;
BEGIN
  IF (SELECT auth.uid()) IS NULL
     OR NOT private.has_analytics_permission(p_restaurant_id,'analytics.cash') THEN
    RAISE EXCEPTION 'Accès caisse Analytics refusé.' USING ERRCODE='42501';
  END IF;

  -- A void can happen after a previous sync. Remove its old imported row
  -- so the cash report cannot keep counting a cancelled payment.
  WITH source_transactions AS (
    SELECT t.value AS tx
    FROM public.restaurant_app_state state
    CROSS JOIN LATERAL (
      SELECT c.value AS closing
      FROM jsonb_array_elements(
        CASE WHEN jsonb_typeof(state.payload->'cashRegister'->'closings')='array'
          THEN state.payload->'cashRegister'->'closings' ELSE '[]'::jsonb END
      ) c(value)
    ) closures
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(closures.closing->'transactions')='array'
        THEN closures.closing->'transactions' ELSE '[]'::jsonb END
    ) t(value)
    WHERE state.restaurant_id=p_restaurant_id

    UNION ALL

    SELECT t.value AS tx
    FROM public.restaurant_app_state state
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(state.payload->'cashRegister'->'currentCycle'->'transactions')='array'
        THEN state.payload->'cashRegister'->'currentCycle'->'transactions' ELSE '[]'::jsonb END
    ) t(value)
    WHERE state.restaurant_id=p_restaurant_id
  )
  DELETE FROM public.restaurant_analytics_payments existing
  USING source_transactions source
  WHERE existing.restaurant_id=p_restaurant_id
    AND existing.source='cash_register_snapshot'
    AND existing.transaction_id=source.tx->>'id'
    AND nullif(source.tx->>'voidedAt','') IS NOT NULL;

  WITH cash AS (
    SELECT payload->'cashRegister' AS register
    FROM public.restaurant_app_state
    WHERE restaurant_id=p_restaurant_id
  ), closures AS (
    SELECT c.value AS closing
    FROM cash, LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(cash.register->'closings')='array'
        THEN cash.register->'closings' ELSE '[]'::jsonb END
    ) c(value)
  ), transactions AS (
    SELECT closing->>'id' AS closing_id,t.value AS tx
    FROM closures, LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(closing->'transactions')='array'
        THEN closing->'transactions' ELSE '[]'::jsonb END
    ) t(value)
    UNION ALL
    SELECT coalesce(register->'currentCycle'->>'id','cycle-open') AS closing_id,t.value AS tx
    FROM cash, LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(register->'currentCycle'->'transactions')='array'
        THEN register->'currentCycle'->'transactions' ELSE '[]'::jsonb END
    ) t(value)
  ), normalized AS (
    SELECT
      nullif(tx->>'id','') AS transaction_id,
      closing_id,
      coalesce(private.atlas_try_timestamptz(tx->>'createdAt'),now()) AS paid_at,
      nullif(tx->>'tableName','') AS table_name,
      coalesce(nullif(tx->>'method',''),'unknown') AS payment_method,
      coalesce(private.atlas_try_bigint(tx->>'amountCents'),0) AS amount_cents,
      coalesce(private.atlas_try_bigint(tx->>'tipCents'),0) AS tip_cents,
      tx AS raw_transaction
    FROM transactions
    WHERE nullif(tx->>'voidedAt','') IS NULL
  )
  INSERT INTO public.restaurant_analytics_payments
    (restaurant_id,transaction_id,closing_id,paid_at,table_name,payment_method,
     amount_cents,tip_cents,raw_transaction,imported_at)
  SELECT p_restaurant_id,transaction_id,closing_id,paid_at,table_name,payment_method,
    amount_cents,least(greatest(tip_cents,0),amount_cents),raw_transaction,now()
  FROM normalized
  WHERE transaction_id IS NOT NULL AND amount_cents>=0
  ON CONFLICT (restaurant_id,transaction_id) DO UPDATE SET
    closing_id=excluded.closing_id,
    paid_at=excluded.paid_at,
    table_name=excluded.table_name,
    payment_method=excluded.payment_method,
    amount_cents=excluded.amount_cents,
    tip_cents=excluded.tip_cents,
    raw_transaction=excluded.raw_transaction,
    imported_at=now();

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$function$;

REVOKE ALL ON FUNCTION public.atlas_analytics_sync_cash_snapshot(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.atlas_analytics_sync_cash_snapshot(uuid) TO authenticated;
