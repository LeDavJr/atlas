-- Reconcile Admin and Pad orders/payments, and expose the newly recorded stock history.
CREATE OR REPLACE FUNCTION public.atlas_analytics_get_filtered_report(p_restaurant_id uuid, p_report_id text, p_period_start timestamp with time zone, p_period_end timestamp with time zone, p_limit integer DEFAULT 50, p_employee_id text DEFAULT NULL::text, p_product_id text DEFAULT NULL::text, p_service text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_timezone text;
  v_limit integer := greatest(1,least(coalesce(p_limit,50),100));
  v_result jsonb;
  v_orders jsonb := '[]'::jsonb;
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN RAISE EXCEPTION 'Authentification requise.' USING ERRCODE='42501'; END IF;
  IF p_restaurant_id IS NULL OR p_period_start IS NULL OR p_period_end IS NULL OR p_period_end<=p_period_start
     OR p_period_end-p_period_start>interval '731 days' THEN
    RAISE EXCEPTION 'Période invalide.' USING ERRCODE='22023';
  END IF;
  IF NOT private.has_analytics_permission(p_restaurant_id,'analytics.access') OR NOT private.has_analytics_permission(
    p_restaurant_id,CASE p_report_id WHEN 'overview' THEN 'analytics.overview'
      WHEN 'orders_trend' THEN 'analytics.sales' WHEN 'products' THEN 'analytics.sales'
      WHEN 'employee_sales' THEN 'analytics.sales.employee' WHEN 'stock_movements' THEN 'analytics.stock'
      WHEN 'reservations' THEN 'analytics.reservations' ELSE 'invalid' END
  ) THEN RAISE EXCEPTION 'Accès refusé à ce rapport.' USING ERRCODE='42501'; END IF;
  IF p_service IS NOT NULL AND p_service NOT IN ('midi','soir','autre') THEN RAISE EXCEPTION 'Filtre service invalide.' USING ERRCODE='22023'; END IF;
  SELECT timezone INTO v_timezone FROM public.restaurants WHERE id=p_restaurant_id;
  IF v_timezone IS NULL THEN RAISE EXCEPTION 'Restaurant introuvable.' USING ERRCODE='22023'; END IF;

  -- Unify orders created from Admin and employee Pad sessions. Legacy payloads
  -- can store the same ticket in both collections; the ticket id deduplicates it.
  SELECT coalesce(jsonb_agg(d.order_json),'[]'::jsonb) INTO v_orders
  FROM (
    SELECT DISTINCT ON (order_key) order_json
    FROM (
      SELECT coalesce(nullif(o->>'id',''),md5(o::text)) AS order_key,o AS order_json,0 AS priority
      FROM public.restaurant_app_state state
      CROSS JOIN LATERAL jsonb_array_elements(v_orders) o
      WHERE state.restaurant_id=p_restaurant_id
      UNION ALL
      SELECT coalesce(nullif(o->>'id',''),md5(o::text)) AS order_key,o AS order_json,1 AS priority
      FROM public.restaurant_app_state state
      CROSS JOIN LATERAL jsonb_each(CASE WHEN jsonb_typeof(state.payload->'employeePadSessionsByEmployee')='object' THEN state.payload->'employeePadSessionsByEmployee' ELSE '{}'::jsonb END) employee
      CROSS JOIN LATERAL (
        SELECT value AS session FROM jsonb_array_elements(CASE WHEN jsonb_typeof(employee.value->'activeTables')='array' THEN employee.value->'activeTables' ELSE '[]'::jsonb END)
        UNION ALL
        SELECT value AS session FROM jsonb_array_elements(CASE WHEN jsonb_typeof(employee.value->'completedOrders')='array' THEN employee.value->'completedOrders' ELSE '[]'::jsonb END)
      ) sessions
      CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(sessions.session->'sentOrders')='array' THEN sessions.session->'sentOrders' ELSE '[]'::jsonb END) o
      WHERE state.restaurant_id=p_restaurant_id
    ) combined
    ORDER BY order_key,priority
  ) d;

  -- Normalized data takes precedence as soon as it exists.
  IF (p_report_id IN ('overview','orders_trend','products','employee_sales')
        AND EXISTS (SELECT 1 FROM public.service_orders so WHERE so.restaurant_id=p_restaurant_id))
     OR (p_report_id='reservations' AND EXISTS (SELECT 1 FROM public.reservations r WHERE r.restaurant_id=p_restaurant_id))
     OR (p_report_id='stock_movements' AND EXISTS (SELECT 1 FROM public.stock_movements sm WHERE sm.restaurant_id=p_restaurant_id)) THEN
    RETURN public.atlas_analytics_get_filtered_report_normalized(
      p_restaurant_id,p_report_id,p_period_start,p_period_end,v_limit,p_employee_id,p_product_id,p_service
    );
  END IF;

  IF p_report_id='overview' THEN
    WITH legacy_orders AS (
      SELECT o,coalesce(nullif(o->>'serverSentAt','')::timestamptz,nullif(o->>'createdAt','')::timestamptz) AS ordered_at,
        coalesce(emp.employee_id,nullif(trim(o->>'employeeName'),''),'unassigned') AS employee_id
      FROM public.restaurant_app_state state
      CROSS JOIN LATERAL jsonb_array_elements(v_orders) o
      LEFT JOIN LATERAL (
        SELECT e->>'id' AS employee_id
        FROM jsonb_array_elements(CASE WHEN jsonb_typeof(state.payload->'employees')='array' THEN state.payload->'employees' ELSE '[]'::jsonb END) e
        WHERE lower(trim(concat_ws(' ',nullif(trim(e->>'firstName'),''),nullif(trim(e->>'lastName'),''))))=lower(trim(coalesce(o->>'employeeName','')))
        LIMIT 1
      ) emp ON true
      WHERE state.restaurant_id=p_restaurant_id
    ), filtered AS (
      SELECT * FROM legacy_orders
      WHERE ordered_at>=p_period_start AND ordered_at<p_period_end
        AND lower(coalesce(o->>'status','')) NOT IN ('cancelled','canceled','annule','annulee','void','deleted')
        AND (p_employee_id IS NULL OR employee_id=p_employee_id)
        AND (p_service IS NULL OR CASE WHEN extract(hour FROM (ordered_at AT TIME ZONE v_timezone)) BETWEEN 10 AND 14 THEN 'midi'
          WHEN extract(hour FROM (ordered_at AT TIME ZONE v_timezone)) BETWEEN 17 AND 23 THEN 'soir' ELSE 'autre' END=p_service)
    ), lines AS (
      SELECT f.*,i
      FROM filtered f
      LEFT JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(f.o->'items')='array' THEN f.o->'items' ELSE '[]'::jsonb END) i
        ON p_product_id IS NULL OR i->>'productId'=p_product_id
      WHERE p_product_id IS NULL OR i->>'productId'=p_product_id
    )
    SELECT jsonb_build_object('report_id',p_report_id,'period_start',p_period_start,'period_end',p_period_end,
      'orders_count',count(DISTINCT coalesce(o->>'id',md5(o::text))),
      'ordered_items_amount',coalesce(sum(greatest(coalesce(nullif(i->>'quantity','')::numeric,0),0)*greatest(coalesce(nullif(i->>'price','')::numeric,0),0)),0),
      'items_count',coalesce(sum(greatest(coalesce(nullif(i->>'quantity','')::numeric,0),0)),0),
      'employees_count',count(DISTINCT employee_id),'currency',(SELECT currency FROM public.restaurants WHERE id=p_restaurant_id),
      'amount_semantics','ordered_items_not_cash_received','source','restaurant_app_state.serviceOrders')
    INTO v_result FROM lines;

  ELSIF p_report_id='orders_trend' THEN
    WITH legacy_lines AS (
      SELECT (coalesce(nullif(o->>'serverSentAt','')::timestamptz,nullif(o->>'createdAt','')::timestamptz) AT TIME ZONE v_timezone)::date AS day,
        coalesce(nullif(i->>'quantity','')::numeric,0) AS quantity,coalesce(nullif(i->>'price','')::numeric,0) AS price,
        o,i,coalesce(emp.employee_id,nullif(trim(o->>'employeeName'),''),'unassigned') AS employee_id,
        coalesce(nullif(o->>'serverSentAt','')::timestamptz,nullif(o->>'createdAt','')::timestamptz) AS ordered_at
      FROM public.restaurant_app_state state
      CROSS JOIN LATERAL jsonb_array_elements(v_orders) o
      LEFT JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(o->'items')='array' THEN o->'items' ELSE '[]'::jsonb END) i ON true
      LEFT JOIN LATERAL (
        SELECT e->>'id' AS employee_id FROM jsonb_array_elements(CASE WHEN jsonb_typeof(state.payload->'employees')='array' THEN state.payload->'employees' ELSE '[]'::jsonb END) e
        WHERE lower(trim(concat_ws(' ',nullif(trim(e->>'firstName'),''),nullif(trim(e->>'lastName'),''))))=lower(trim(coalesce(o->>'employeeName',''))) LIMIT 1
      ) emp ON true
      WHERE state.restaurant_id=p_restaurant_id
    ), filtered AS (
      SELECT * FROM legacy_lines
      WHERE ordered_at>=p_period_start AND ordered_at<p_period_end
        AND lower(coalesce(o->>'status','')) NOT IN ('cancelled','canceled','annule','annulee','void','deleted')
        AND (p_employee_id IS NULL OR employee_id=p_employee_id)
        AND (p_product_id IS NULL OR i->>'productId'=p_product_id)
        AND (p_service IS NULL OR CASE WHEN extract(hour FROM (ordered_at AT TIME ZONE v_timezone)) BETWEEN 10 AND 14 THEN 'midi'
          WHEN extract(hour FROM (ordered_at AT TIME ZONE v_timezone)) BETWEEN 17 AND 23 THEN 'soir' ELSE 'autre' END=p_service)
    )
    SELECT jsonb_build_object('report_id',p_report_id,'period_start',p_period_start,'period_end',p_period_end,
      'rows',coalesce(jsonb_agg(jsonb_build_object('day',day,'orders_count',orders_count,'ordered_items_amount',ordered_items_amount) ORDER BY day),'[]'::jsonb),
      'amount_semantics','ordered_items_not_cash_received','source','restaurant_app_state.serviceOrders')
    INTO v_result FROM (
      SELECT day,count(DISTINCT coalesce(o->>'id',md5(o::text))) AS orders_count,sum(quantity*price) AS ordered_items_amount
      FROM filtered GROUP BY day
    ) x;

  ELSIF p_report_id='products' THEN
    WITH legacy_lines AS (
      SELECT o,i,(coalesce(nullif(o->>'serverSentAt','')::timestamptz,nullif(o->>'createdAt','')::timestamptz)) AS ordered_at,
        coalesce(nullif(i->>'productId',''),'unknown') AS product_id,coalesce(nullif(i->>'name',''),'Article sans nom') AS product_name,
        coalesce(nullif(i->>'categoryName',''),'Sans catégorie') AS category_name,
        greatest(coalesce(nullif(i->>'quantity','')::numeric,0),0) AS quantity,
        greatest(coalesce(nullif(i->>'price','')::numeric,0),0) AS price,
        coalesce(emp.employee_id,nullif(trim(o->>'employeeName'),''),'unassigned') AS employee_id
      FROM public.restaurant_app_state state
      CROSS JOIN LATERAL jsonb_array_elements(v_orders) o
      CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(o->'items')='array' THEN o->'items' ELSE '[]'::jsonb END) i
      LEFT JOIN LATERAL (
        SELECT e->>'id' AS employee_id FROM jsonb_array_elements(CASE WHEN jsonb_typeof(state.payload->'employees')='array' THEN state.payload->'employees' ELSE '[]'::jsonb END) e
        WHERE lower(trim(concat_ws(' ',nullif(trim(e->>'firstName'),''),nullif(trim(e->>'lastName'),''))))=lower(trim(coalesce(o->>'employeeName',''))) LIMIT 1
      ) emp ON true
      WHERE state.restaurant_id=p_restaurant_id
    ), filtered AS (
      SELECT * FROM legacy_lines
      WHERE ordered_at>=p_period_start AND ordered_at<p_period_end
        AND lower(coalesce(o->>'status','')) NOT IN ('cancelled','canceled','annule','annulee','void','deleted')
        AND (p_employee_id IS NULL OR employee_id=p_employee_id)
        AND (p_product_id IS NULL OR product_id=p_product_id)
        AND (p_service IS NULL OR CASE WHEN extract(hour FROM (ordered_at AT TIME ZONE v_timezone)) BETWEEN 10 AND 14 THEN 'midi'
          WHEN extract(hour FROM (ordered_at AT TIME ZONE v_timezone)) BETWEEN 17 AND 23 THEN 'soir' ELSE 'autre' END=p_service)
    )
    SELECT jsonb_build_object('report_id',p_report_id,'period_start',p_period_start,'period_end',p_period_end,
      'rows',coalesce(jsonb_agg(jsonb_build_object('product_id',product_id,'product_name',product_name,'category_name',category_name,
        'quantity',quantity,'ordered_items_amount',quantity*price) ORDER BY quantity*price DESC),'[]'::jsonb),
      'amount_semantics','ordered_items_not_cash_received','source','restaurant_app_state.serviceOrders')
    INTO v_result FROM (
      SELECT product_id,product_name,category_name,sum(quantity) AS quantity,
        CASE WHEN sum(quantity)=0 THEN 0 ELSE sum(quantity*price)/sum(quantity) END AS price,
        sum(quantity*price) AS ordered_items_amount
      FROM filtered GROUP BY product_id,product_name,category_name ORDER BY 5 DESC LIMIT v_limit
    ) x;

  ELSIF p_report_id='employee_sales' THEN
    WITH legacy_lines AS (
      SELECT o,i,coalesce(nullif(trim(o->>'employeeName'),''),'Non attribué') AS employee_name,
        coalesce(emp.employee_id,nullif(trim(o->>'employeeName'),''),'unassigned') AS employee_id,
        coalesce(nullif(o->>'serverSentAt','')::timestamptz,nullif(o->>'createdAt','')::timestamptz) AS ordered_at,
        greatest(coalesce(nullif(i->>'quantity','')::numeric,0),0) AS quantity,
        greatest(coalesce(nullif(i->>'price','')::numeric,0),0) AS price
      FROM public.restaurant_app_state state
      CROSS JOIN LATERAL jsonb_array_elements(v_orders) o
      LEFT JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(o->'items')='array' THEN o->'items' ELSE '[]'::jsonb END) i ON true
      LEFT JOIN LATERAL (
        SELECT e->>'id' AS employee_id FROM jsonb_array_elements(CASE WHEN jsonb_typeof(state.payload->'employees')='array' THEN state.payload->'employees' ELSE '[]'::jsonb END) e
        WHERE lower(trim(concat_ws(' ',nullif(trim(e->>'firstName'),''),nullif(trim(e->>'lastName'),''))))=lower(trim(coalesce(o->>'employeeName',''))) LIMIT 1
      ) emp ON true
      WHERE state.restaurant_id=p_restaurant_id
    ), filtered AS (
      SELECT * FROM legacy_lines
      WHERE ordered_at>=p_period_start AND ordered_at<p_period_end
        AND lower(coalesce(o->>'status','')) NOT IN ('cancelled','canceled','annule','annulee','void','deleted')
        AND (p_employee_id IS NULL OR employee_id=p_employee_id)
        AND (p_product_id IS NULL OR i->>'productId'=p_product_id)
        AND (p_service IS NULL OR CASE WHEN extract(hour FROM (ordered_at AT TIME ZONE v_timezone)) BETWEEN 10 AND 14 THEN 'midi'
          WHEN extract(hour FROM (ordered_at AT TIME ZONE v_timezone)) BETWEEN 17 AND 23 THEN 'soir' ELSE 'autre' END=p_service)
    )
    SELECT jsonb_build_object('report_id',p_report_id,'period_start',p_period_start,'period_end',p_period_end,
      'rows',coalesce(jsonb_agg(jsonb_build_object('server_user_id',employee_id,'employee_name',employee_name,
        'orders_count',orders_count,'ordered_items_amount',ordered_items_amount) ORDER BY ordered_items_amount DESC),'[]'::jsonb),
      'amount_semantics','ordered_items_not_cash_received','source','restaurant_app_state.serviceOrders')
    INTO v_result FROM (
      SELECT employee_id,employee_name,count(DISTINCT coalesce(o->>'id',md5(o::text))) AS orders_count,
        sum(quantity*price) AS ordered_items_amount
      FROM filtered GROUP BY employee_id,employee_name ORDER BY 4 DESC LIMIT v_limit
    ) x;

  ELSIF p_report_id='stock_movements' THEN
    SELECT jsonb_build_object('report_id',p_report_id,'period_start',p_period_start,'period_end',p_period_end,
      'movement_count',count(*),
      'rows',coalesce(jsonb_agg(jsonb_build_object(
        'product_name',coalesce(nullif(m->>'productName',''),'Article supprimé'),
        'product_id',m->>'productId',
        'quantity_change',coalesce(nullif(m->>'quantityChange','')::numeric,0),
        'unit',coalesce(nullif(m->>'unit',''),'unité'),
        'reason',coalesce(nullif(m->>'reason',''),'ajustement'),
        'employee_name',coalesce(nullif(m->>'employeeName',''),'Administration'),
        'created_at',nullif(m->>'createdAt','')::timestamptz
      ) ORDER BY nullif(m->>'createdAt','')::timestamptz DESC),'[]'::jsonb),
      'source','restaurant_app_state.stockMovements',
      'notice',CASE WHEN count(*)=0 THEN 'Le suivi commence à partir de l’activation de l’historique. Les anciennes variations ne sont pas reconstituées.' ELSE NULL END)
    INTO v_result
    FROM public.restaurant_app_state state
    CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(state.payload->'stockMovements')='array' THEN state.payload->'stockMovements' ELSE '[]'::jsonb END) m
    WHERE state.restaurant_id=p_restaurant_id
      AND nullif(m->>'createdAt','')::timestamptz>=p_period_start
      AND nullif(m->>'createdAt','')::timestamptz<p_period_end
      AND (p_product_id IS NULL OR m->>'productId'=p_product_id);

  ELSIF p_report_id='reservations' THEN
    WITH reservation_rows AS (
      SELECT
        CASE WHEN coalesce(r->>'date','') ~ '(Z|[+-][0-9]{2}:[0-9]{2})$'
          THEN (r->>'date')::timestamptz
          ELSE ((r->>'date')::timestamp AT TIME ZONE v_timezone) END AS booking_at,
        coalesce(nullif(r->>'status',''),'Non précisé') AS status,
        greatest(coalesce(nullif(r->>'guests','')::integer,0),0) AS guests
      FROM public.restaurant_app_state state
      CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(state.payload->'reservations')='array' THEN state.payload->'reservations' ELSE '[]'::jsonb END) r
      WHERE state.restaurant_id=p_restaurant_id
    ), filtered AS (
      SELECT * FROM reservation_rows
      WHERE booking_at>=p_period_start AND booking_at<p_period_end
        AND (p_service IS NULL OR CASE WHEN extract(hour FROM (booking_at AT TIME ZONE v_timezone)) BETWEEN 10 AND 14 THEN 'midi'
          WHEN extract(hour FROM (booking_at AT TIME ZONE v_timezone)) BETWEEN 17 AND 23 THEN 'soir' ELSE 'autre' END=p_service)
    )
    SELECT jsonb_build_object('report_id',p_report_id,'period_start',p_period_start,'period_end',p_period_end,
      'reservations_count',count(*),'guests_count',coalesce(sum(guests),0),
      'rows',coalesce((SELECT jsonb_agg(to_jsonb(y) ORDER BY y.booking_day,y.status) FROM (
        SELECT (booking_at AT TIME ZONE v_timezone)::date AS booking_day,status,count(*) AS reservations_count,sum(guests) AS guests_count
        FROM filtered GROUP BY 1,2
      ) y),'[]'::jsonb),'source','restaurant_app_state.reservations')
    INTO v_result FROM filtered;
  ELSE
    RAISE EXCEPTION 'Rapport inconnu.' USING ERRCODE='22023';
  END IF;

  INSERT INTO public.restaurant_analytics_audit(restaurant_id,user_id,event_type,report_id,period_start,period_end)
  VALUES(p_restaurant_id,(SELECT auth.uid()),'report_view',p_report_id,p_period_start,p_period_end);
  RETURN coalesce(v_result,'{}'::jsonb);
END;
$function$

REVOKE ALL ON FUNCTION public.atlas_analytics_get_filtered_report(uuid,text,timestamptz,timestamptz,integer,text,text,text) FROM public,anon;
GRANT EXECUTE ON FUNCTION public.atlas_analytics_get_filtered_report(uuid,text,timestamptz,timestamptz,integer,text,text,text) TO authenticated;
CREATE OR REPLACE FUNCTION public.atlas_analytics_get_tax_report(p_restaurant_id uuid, p_period_start timestamp with time zone, p_period_end timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE v_result jsonb; v_normalized_count bigint; v_orders jsonb := '[]'::jsonb;
BEGIN
  IF (SELECT auth.uid()) IS NULL OR NOT private.has_analytics_permission(p_restaurant_id,'analytics.tax') THEN
    RAISE EXCEPTION 'Accès à l''analyse TVA refusé.' USING ERRCODE='42501';
  END IF;
  IF p_period_start IS NULL OR p_period_end IS NULL OR p_period_end<=p_period_start
     OR p_period_end-p_period_start>interval '731 days' THEN RAISE EXCEPTION 'Période invalide.' USING ERRCODE='22023'; END IF;
  SELECT coalesce(jsonb_agg(d.order_json),'[]'::jsonb) INTO v_orders
  FROM (
    SELECT DISTINCT ON (order_key) order_json FROM (
      SELECT coalesce(nullif(o->>'id',''),md5(o::text)) AS order_key,o AS order_json,0 AS priority
      FROM public.restaurant_app_state state
      CROSS JOIN LATERAL jsonb_array_elements(v_orders) o
      WHERE state.restaurant_id=p_restaurant_id
      UNION ALL
      SELECT coalesce(nullif(o->>'id',''),md5(o::text)) AS order_key,o AS order_json,1 AS priority
      FROM public.restaurant_app_state state
      CROSS JOIN LATERAL jsonb_each(CASE WHEN jsonb_typeof(state.payload->'employeePadSessionsByEmployee')='object' THEN state.payload->'employeePadSessionsByEmployee' ELSE '{}'::jsonb END) employee
      CROSS JOIN LATERAL (
        SELECT value AS session FROM jsonb_array_elements(CASE WHEN jsonb_typeof(employee.value->'activeTables')='array' THEN employee.value->'activeTables' ELSE '[]'::jsonb END)
        UNION ALL
        SELECT value AS session FROM jsonb_array_elements(CASE WHEN jsonb_typeof(employee.value->'completedOrders')='array' THEN employee.value->'completedOrders' ELSE '[]'::jsonb END)
      ) sessions
      CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(sessions.session->'sentOrders')='array' THEN sessions.session->'sentOrders' ELSE '[]'::jsonb END) o
      WHERE state.restaurant_id=p_restaurant_id
    ) combined ORDER BY order_key,priority
  ) d;

  SELECT count(*) INTO v_normalized_count FROM public.service_order_items i
  JOIN public.service_orders so ON so.id=i.order_id AND so.restaurant_id=i.restaurant_id
  WHERE i.restaurant_id=p_restaurant_id AND coalesce(so.sent_at,so.created_at)>=p_period_start
    AND coalesce(so.sent_at,so.created_at)<p_period_end
    AND lower(coalesce(so.status,'')) NOT IN ('cancelled','canceled','annule','annulee','void','deleted');
  IF v_normalized_count>0 THEN
    SELECT jsonb_build_object('known_lines',count(*) FILTER (WHERE i.vat_rate_snapshot IS NOT NULL),
      'unknown_lines',count(*) FILTER (WHERE i.vat_rate_snapshot IS NULL),
      'rows',coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.vat_rate_snapshot),'[]'::jsonb))
    INTO v_result FROM (
      SELECT i.vat_rate_snapshot,sum(i.quantity*i.unit_price-i.discount_amount_snapshot) AS amount_including_tax,
        sum(coalesce(i.vat_amount_snapshot,CASE WHEN i.vat_rate_snapshot IS NOT NULL THEN
          (i.quantity*i.unit_price-i.discount_amount_snapshot)*i.vat_rate_snapshot/(100+i.vat_rate_snapshot) ELSE NULL END)) AS vat_amount,
        count(*) AS line_count
      FROM public.service_order_items i JOIN public.service_orders so ON so.id=i.order_id AND so.restaurant_id=i.restaurant_id
      WHERE i.restaurant_id=p_restaurant_id AND coalesce(so.sent_at,so.created_at)>=p_period_start
        AND coalesce(so.sent_at,so.created_at)<p_period_end
        AND lower(coalesce(so.status,'')) NOT IN ('cancelled','canceled','annule','annulee','void','deleted')
      GROUP BY i.vat_rate_snapshot
    ) x;
  ELSE
    WITH legacy_lines AS (
      SELECT greatest(coalesce(nullif(i->>'quantity','')::numeric,0),0) AS quantity,
        greatest(coalesce(nullif(i->>'price','')::numeric,0),0) AS unit_price
      FROM public.restaurant_app_state state
      CROSS JOIN LATERAL jsonb_array_elements(v_orders) o
      CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(o->'items')='array' THEN o->'items' ELSE '[]'::jsonb END) i
      WHERE state.restaurant_id=p_restaurant_id
        AND coalesce(nullif(o->>'serverSentAt','')::timestamptz,nullif(o->>'createdAt','')::timestamptz)>=p_period_start
        AND coalesce(nullif(o->>'serverSentAt','')::timestamptz,nullif(o->>'createdAt','')::timestamptz)<p_period_end
        AND lower(coalesce(o->>'status','')) NOT IN ('cancelled','canceled','annule','annulee','void','deleted')
    )
    SELECT jsonb_build_object('known_lines',0,'unknown_lines',count(*),
      'rows',CASE WHEN count(*)=0 THEN '[]'::jsonb ELSE jsonb_build_array(jsonb_build_object(
        'vat_rate_snapshot',NULL,'amount_including_tax',sum(quantity*unit_price),'vat_amount',NULL,'line_count',count(*)
      )) END,
      'source','restaurant_app_state.serviceOrders',
      'vat_notice','Les anciennes lignes ne contiennent pas le taux historique : TVA non reconstituée.')
    INTO v_result FROM legacy_lines;
  END IF;
  RETURN coalesce(v_result,'{}'::jsonb);
END;
$function$

REVOKE ALL ON FUNCTION public.atlas_analytics_get_tax_report(uuid,timestamptz,timestamptz) FROM public,anon;
GRANT EXECUTE ON FUNCTION public.atlas_analytics_get_tax_report(uuid,timestamptz,timestamptz) TO authenticated;
CREATE OR REPLACE FUNCTION public.atlas_analytics_get_cash_report(
  p_restaurant_id uuid,p_period_start timestamptz,p_period_end timestamptz
) RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS $function$
DECLARE v_result jsonb;
BEGIN
  IF (SELECT auth.uid()) IS NULL OR NOT private.has_analytics_permission(p_restaurant_id,'analytics.cash') THEN
    RAISE EXCEPTION 'Accès aux encaissements refusé.' USING ERRCODE='42501';
  END IF;
  IF p_period_start IS NULL OR p_period_end IS NULL OR p_period_end<=p_period_start
     OR p_period_end-p_period_start>interval '731 days' THEN
    RAISE EXCEPTION 'Période invalide.' USING ERRCODE='22023';
  END IF;
  WITH session_rows AS (
    SELECT sessions.session
    FROM public.restaurant_app_state state
    CROSS JOIN LATERAL jsonb_each(CASE WHEN jsonb_typeof(state.payload->'employeePadSessionsByEmployee')='object' THEN state.payload->'employeePadSessionsByEmployee' ELSE '{}'::jsonb END) employee
    CROSS JOIN LATERAL (
      SELECT value AS session FROM jsonb_array_elements(CASE WHEN jsonb_typeof(employee.value->'activeTables')='array' THEN employee.value->'activeTables' ELSE '[]'::jsonb END)
      UNION ALL
      SELECT value AS session FROM jsonb_array_elements(CASE WHEN jsonb_typeof(employee.value->'completedOrders')='array' THEN employee.value->'completedOrders' ELSE '[]'::jsonb END)
    ) sessions
    WHERE state.restaurant_id=p_restaurant_id
  ), session_transactions AS (
    SELECT DISTINCT ON (tx->>'id')
      tx->>'id' AS transaction_id,
      nullif(tx->>'createdAt','')::timestamptz AS paid_at,
      nullif(s.session->>'tableName','') AS table_name,
      coalesce(nullif(tx->>'method',''),nullif(tx->>'methodLabel',''),'unknown') AS payment_method,
      coalesce(nullif(tx->>'amountCents','')::bigint,0) AS amount_cents,
      coalesce(nullif(tx->>'tipCents','')::bigint,0) AS tip_cents,
      tx AS raw_transaction
    FROM session_rows s
    CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(s.session->'paymentData'->'transactions')='array' THEN s.session->'paymentData'->'transactions' ELSE '[]'::jsonb END) tx
    WHERE nullif(tx->>'id','') IS NOT NULL AND nullif(tx->>'voidedAt','') IS NULL
      AND coalesce(tx->>'allocationType','settlement')='settlement'
    ORDER BY tx->>'id',nullif(tx->>'createdAt','')::timestamptz DESC
  ), combined AS (
    SELECT transaction_id,paid_at,table_name,payment_method,amount_cents,tip_cents,source,raw_transaction
    FROM public.restaurant_analytics_payments
    WHERE restaurant_id=p_restaurant_id
    UNION ALL
    SELECT s.transaction_id,s.paid_at,s.table_name,s.payment_method,s.amount_cents,s.tip_cents,'employee_pad_session',s.raw_transaction
    FROM session_transactions s
    WHERE NOT EXISTS (SELECT 1 FROM public.restaurant_analytics_payments existing
      WHERE existing.restaurant_id=p_restaurant_id AND existing.transaction_id=s.transaction_id)
  ), period_payments AS (
    SELECT * FROM combined WHERE paid_at>=p_period_start AND paid_at<p_period_end
  )
  SELECT jsonb_build_object(
    'payment_count',count(*),
    'gross_collected_cents',coalesce(sum(amount_cents+tip_cents),0),
    'net_sales_cents',coalesce(sum(amount_cents),0),
    'tips_cents',coalesce(sum(tip_cents),0),
    'by_method',coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.amount_cents DESC) FROM (
      SELECT payment_method,count(*) AS payment_count,sum(amount_cents) AS amount_cents,
        sum(tip_cents) AS tips_cents,sum(amount_cents) AS net_sales_cents,
        sum(amount_cents+tip_cents) AS gross_collected_cents
      FROM period_payments GROUP BY payment_method
    ) x),'[]'::jsonb),
    'rows',coalesce((SELECT jsonb_agg(to_jsonb(y) ORDER BY y.paid_at DESC) FROM (
      SELECT transaction_id,paid_at,table_name,payment_method,amount_cents,tip_cents,
        amount_cents AS net_sales_cents,amount_cents+tip_cents AS gross_collected_cents
      FROM period_payments ORDER BY paid_at DESC LIMIT 500
    ) y),'[]'::jsonb),
    'amount_semantics','cash_register_and_employee_session_settlements_deduplicated'
  ) INTO v_result FROM period_payments;
  RETURN coalesce(v_result,'{}'::jsonb);
END;
$function$;
REVOKE ALL ON FUNCTION public.atlas_analytics_get_cash_report(uuid,timestamptz,timestamptz) FROM public,anon;
GRANT EXECUTE ON FUNCTION public.atlas_analytics_get_cash_report(uuid,timestamptz,timestamptz) TO authenticated;
