-- Make analytics cash reporting resilient to malformed JSON values.
-- The main application-state payload is intentionally flexible; reporting must
-- ignore invalid numeric/timestamp fields instead of failing the whole report.

CREATE OR REPLACE FUNCTION public.atlas_analytics_get_cash_report(
  p_restaurant_id uuid,
  p_period_start timestamp with time zone,
  p_period_end timestamp with time zone
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path TO ''
AS $function$
DECLARE
  v_result jsonb;
BEGIN
  IF (SELECT auth.uid()) IS NULL
     OR NOT private.has_analytics_permission(p_restaurant_id,'analytics.cash') THEN
    RAISE EXCEPTION 'Accès aux encaissements refusé.' USING ERRCODE='42501';
  END IF;
  IF p_period_start IS NULL OR p_period_end IS NULL OR p_period_end<=p_period_start
     OR p_period_end-p_period_start>interval '731 days' THEN
    RAISE EXCEPTION 'Période invalide.' USING ERRCODE='22023';
  END IF;
  WITH session_rows AS (
    SELECT sessions.session
    FROM public.restaurant_app_state state
    CROSS JOIN LATERAL jsonb_each(
      CASE WHEN jsonb_typeof(state.payload->'employeePadSessionsByEmployee')='object'
        THEN state.payload->'employeePadSessionsByEmployee' ELSE '{}'::jsonb END
    ) employee
    CROSS JOIN LATERAL (
      SELECT value AS session FROM jsonb_array_elements(
        CASE WHEN jsonb_typeof(employee.value->'activeTables')='array'
          THEN employee.value->'activeTables' ELSE '[]'::jsonb END
      )
      UNION ALL
      SELECT value AS session FROM jsonb_array_elements(
        CASE WHEN jsonb_typeof(employee.value->'completedOrders')='array'
          THEN employee.value->'completedOrders' ELSE '[]'::jsonb END
      )
    ) sessions
    WHERE state.restaurant_id=p_restaurant_id
  ), session_transactions AS (
    SELECT DISTINCT ON (tx->>'id')
      tx->>'id' AS transaction_id,
      private.atlas_try_timestamptz(tx->>'createdAt') AS paid_at,
      nullif(s.session->>'tableName','') AS table_name,
      coalesce(nullif(tx->>'method',''),nullif(tx->>'methodLabel',''),'unknown') AS payment_method,
      coalesce(private.atlas_try_bigint(tx->>'amountCents'),0) AS amount_cents,
      coalesce(private.atlas_try_bigint(tx->>'tipCents'),0) AS tip_cents,
      tx AS raw_transaction
    FROM session_rows s
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(s.session->'paymentData'->'transactions')='array'
        THEN s.session->'paymentData'->'transactions' ELSE '[]'::jsonb END
    ) tx
    WHERE nullif(tx->>'id','') IS NOT NULL
      AND nullif(tx->>'voidedAt','') IS NULL
      AND coalesce(tx->>'allocationType','settlement')='settlement'
    ORDER BY tx->>'id',private.atlas_try_timestamptz(tx->>'createdAt') DESC NULLS LAST
  ), combined AS (
    SELECT transaction_id,paid_at,table_name,payment_method,amount_cents,tip_cents,source,raw_transaction
    FROM public.restaurant_analytics_payments
    WHERE restaurant_id=p_restaurant_id
    UNION ALL
    SELECT s.transaction_id,s.paid_at,s.table_name,s.payment_method,s.amount_cents,s.tip_cents,
      'employee_pad_session',s.raw_transaction
    FROM session_transactions s
    WHERE NOT EXISTS (
      SELECT 1 FROM public.restaurant_analytics_payments existing
      WHERE existing.restaurant_id=p_restaurant_id
        AND existing.transaction_id=s.transaction_id
    )
  ), period_payments AS (
    SELECT * FROM combined
    WHERE paid_at>=p_period_start AND paid_at<p_period_end
  )
  SELECT jsonb_build_object(
    'payment_count',count(*),
    'gross_collected_cents',coalesce(sum(amount_cents+tip_cents),0),
    'net_sales_cents',coalesce(sum(amount_cents),0),
    'tips_cents',coalesce(sum(tip_cents),0),
    'by_method',coalesce((
      SELECT jsonb_agg(to_jsonb(x) ORDER BY x.amount_cents DESC)
      FROM (
        SELECT payment_method,count(*) AS payment_count,sum(amount_cents) AS amount_cents,
          sum(tip_cents) AS tips_cents,sum(amount_cents) AS net_sales_cents,
          sum(amount_cents+tip_cents) AS gross_collected_cents
        FROM period_payments GROUP BY payment_method
      ) x
    ),'[]'::jsonb),
    'rows',coalesce((
      SELECT jsonb_agg(to_jsonb(y) ORDER BY y.paid_at DESC)
      FROM (
        SELECT transaction_id,paid_at,table_name,payment_method,amount_cents,tip_cents,
          amount_cents AS net_sales_cents,amount_cents+tip_cents AS gross_collected_cents
        FROM period_payments ORDER BY paid_at DESC LIMIT 500
      ) y
    ),'[]'::jsonb),
    'amount_semantics','cash_register_and_employee_session_settlements_deduplicated'
  ) INTO v_result FROM period_payments;
  RETURN coalesce(v_result,'{}'::jsonb);
END;
$function$;

CREATE OR REPLACE FUNCTION public.atlas_analytics_sync_cash_snapshot(p_restaurant_id uuid)
RETURNS integer
LANGUAGE plpgsql
SET search_path TO ''
AS $function$
DECLARE
  v_count integer := 0;
BEGIN
  IF (SELECT auth.uid()) IS NULL
     OR NOT private.has_analytics_permission(p_restaurant_id,'analytics.cash') THEN
    RAISE EXCEPTION 'Accès caisse Analytics refusé.' USING ERRCODE='42501';
  END IF;
  WITH cash AS (
    SELECT payload->'cashRegister' AS register
    FROM public.restaurant_app_state WHERE restaurant_id=p_restaurant_id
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
    SELECT nullif(tx->>'id','') AS transaction_id,closing_id,
      coalesce(private.atlas_try_timestamptz(tx->>'createdAt'),now()) AS paid_at,
      nullif(tx->>'tableName','') AS table_name,
      coalesce(nullif(tx->>'method',''),'unknown') AS payment_method,
      coalesce(private.atlas_try_bigint(tx->>'amountCents'),0) AS amount_cents,
      coalesce(private.atlas_try_bigint(tx->>'tipCents'),0) AS tip_cents,
      tx AS raw_transaction
    FROM transactions
  )
  INSERT INTO public.restaurant_analytics_payments
    (restaurant_id,transaction_id,closing_id,paid_at,table_name,payment_method,
     amount_cents,tip_cents,raw_transaction,imported_at)
  SELECT p_restaurant_id,transaction_id,closing_id,paid_at,table_name,payment_method,
    amount_cents,least(greatest(tip_cents,0),amount_cents),raw_transaction,now()
  FROM normalized
  WHERE transaction_id IS NOT NULL AND amount_cents>=0
  ON CONFLICT (restaurant_id,transaction_id) DO UPDATE SET
    closing_id=excluded.closing_id,paid_at=excluded.paid_at,table_name=excluded.table_name,
    payment_method=excluded.payment_method,amount_cents=excluded.amount_cents,
    tip_cents=excluded.tip_cents,raw_transaction=excluded.raw_transaction,imported_at=now();
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$function$;
