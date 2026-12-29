CREATE OR REPLACE FUNCTION public.atlas_analytics_capture_state_events()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_order jsonb;
  v_old_order jsonb;
  v_item jsonb;
  v_old_item jsonb;
  v_item_id text;
  v_old_qty numeric;
  v_new_qty numeric;
  v_now timestamptz := now();
  v_movement jsonb;
  v_type text;
  v_reason text;
  v_amount numeric;
begin
  -- Snapshot only explicit events. Never infer a discount, offer or cancellation
  -- from a missing field or from an ordinary table close.
  for v_order in
    select value from jsonb_array_elements(
      case when jsonb_typeof(new.payload->'serviceOrders')='array'
        then new.payload->'serviceOrders' else '[]'::jsonb end
    )
  loop
    v_old_order := null;
    if tg_op='UPDATE' and jsonb_typeof(old.payload->'serviceOrders')='array' then
      select value into v_old_order
      from jsonb_array_elements(old.payload->'serviceOrders')
      where value->>'id'=v_order->>'id' limit 1;
    end if;

    if lower(coalesce(v_order->>'cancelled','false')) in ('true','1','yes')
       or lower(coalesce(v_order->>'voided','false')) in ('true','1','yes')
       or lower(coalesce(v_order->>'status','')) in ('cancelled','canceled','annule','annulee','void','deleted') then
      insert into public.restaurant_analytics_events(
        restaurant_id,event_type,source_event_id,happened_at,employee_name,amount_cents,reason,metadata
      ) values (
        new.restaurant_id,'order_cancelled',
        'order-cancel:'||coalesce(v_order->>'id',md5(v_order::text)),
        coalesce(nullif(v_order->>'cancelledAt','')::timestamptz,v_now),
        nullif(v_order->>'employeeName',''),
        round(coalesce((v_order->>'total')::numeric,0)*100)::bigint,
        coalesce(nullif(v_order->>'cancellationReason',''),'Annulation de commande'),
        jsonb_build_object('table_name',v_order->>'tableName','order_id',v_order->>'id')
      ) on conflict (restaurant_id,source_event_id) do nothing;
    end if;

    if v_old_order is not null and jsonb_typeof(v_old_order->'items')='array' then
      for v_old_item in select value from jsonb_array_elements(v_old_order->'items')
      loop
        v_item_id := coalesce(nullif(v_old_item->>'productId',''),nullif(v_old_item->>'id',''),md5(v_old_item::text));
        v_item := null;
        select value into v_item
        from jsonb_array_elements(case when jsonb_typeof(v_order->'items')='array' then v_order->'items' else '[]'::jsonb end)
        where coalesce(nullif(value->>'productId',''),nullif(value->>'id',''),md5(value::text))=v_item_id
        limit 1;
        v_old_qty := greatest(coalesce(nullif(v_old_item->>'quantity','')::numeric,0),0);
        v_new_qty := greatest(coalesce(nullif(v_item->>'quantity','')::numeric,0),0);
        if v_old_qty>v_new_qty then
          insert into public.restaurant_analytics_events(
            restaurant_id,event_type,source_event_id,happened_at,employee_name,product_id,product_name,
            quantity,amount_cents,reason,metadata
          ) values (
            new.restaurant_id,'product_cancelled',
            'product-cancel:'||coalesce(v_order->>'id','')||':'||v_item_id||':'||v_old_qty::text||':'||v_new_qty::text||':'||coalesce(v_order->>'updatedAt',v_order->>'serverSentAt',''),
            v_now,nullif(v_order->>'employeeName',''),v_old_item->>'productId',
            coalesce(v_old_item->>'name','Article'),v_old_qty-v_new_qty,
            round((v_old_qty-v_new_qty)*coalesce((v_old_item->>'price')::numeric,0)*100)::bigint,
            'Article retiré ou quantité réduite',
            jsonb_build_object('order_id',v_order->>'id','table_name',v_order->>'tableName')
          ) on conflict (restaurant_id,source_event_id) do nothing;
        end if;
      end loop;
    end if;

    -- Record only explicit discount/offer fields present on a line.
    if jsonb_typeof(v_order->'items')='array' then
      for v_item in select value from jsonb_array_elements(v_order->'items')
      loop
        v_amount := coalesce(nullif(v_item->>'discountAmount','')::numeric, nullif(v_item->>'discount','')::numeric, 0);
        if v_amount>0 then
          insert into public.restaurant_analytics_events(
            restaurant_id,event_type,source_event_id,happened_at,employee_name,product_id,product_name,
            quantity,amount_cents,reason,metadata
          ) values (
            new.restaurant_id,'discount',
            'discount:'||coalesce(v_order->>'id','')||':'||coalesce(v_item->>'productId',md5(v_item::text)),
            coalesce(nullif(v_order->>'updatedAt','')::timestamptz,v_now),
            nullif(v_order->>'employeeName',''),v_item->>'productId',coalesce(v_item->>'name','Article'),
            greatest(coalesce(nullif(v_item->>'quantity','')::numeric,0),0),round(v_amount*100)::bigint,
            'Remise explicite',jsonb_build_object('order_id',v_order->>'id','table_name',v_order->>'tableName')
          ) on conflict (restaurant_id,source_event_id) do nothing;
        end if;
        if lower(coalesce(v_item->>'offered','false')) in ('true','1','yes') or lower(coalesce(v_item->>'isOffered','false')) in ('true','1','yes') then
          insert into public.restaurant_analytics_events(
            restaurant_id,event_type,source_event_id,happened_at,employee_name,product_id,product_name,
            quantity,amount_cents,reason,metadata
          ) values (
            new.restaurant_id,'offer',
            'offer:'||coalesce(v_order->>'id','')||':'||coalesce(v_item->>'productId',md5(v_item::text)),
            coalesce(nullif(v_order->>'updatedAt','')::timestamptz,v_now),
            nullif(v_order->>'employeeName',''),v_item->>'productId',coalesce(v_item->>'name','Article'),
            greatest(coalesce(nullif(v_item->>'quantity','')::numeric,0),0),
            round(greatest(coalesce(nullif(v_item->>'quantity','')::numeric,0),0)*greatest(coalesce(nullif(v_item->>'price','')::numeric,0),0)*100)::bigint,
            'Article offert',jsonb_build_object('order_id',v_order->>'id','table_name',v_order->>'tableName')
          ) on conflict (restaurant_id,source_event_id) do nothing;
        end if;
      end loop;
    end if;
  end loop;

  -- Stock losses are captured from the existing stock movement ledger.
  if jsonb_typeof(new.payload->'stockMovements')='array' then
    for v_movement in select value from jsonb_array_elements(new.payload->'stockMovements')
    loop
      v_reason := lower(coalesce(v_movement->>'reason',''));
      if v_reason like '%perte%' or v_reason like '%casse%' or v_reason like '%gaspillage%' then
        insert into public.restaurant_analytics_events(
          restaurant_id,event_type,source_event_id,happened_at,employee_name,product_id,product_name,
          quantity,amount_cents,reason,metadata
        ) values (
          new.restaurant_id,'loss','loss:'||coalesce(v_movement->>'id',md5(v_movement::text)),
          coalesce(nullif(v_movement->>'createdAt','')::timestamptz,v_now),
          nullif(v_movement->>'employeeName',''),v_movement->>'productId',
          coalesce(v_movement->>'productName','Article'),
          abs(coalesce(nullif(v_movement->>'quantityChange','')::numeric,0)),
          nullif(v_movement->>'amountCents','')::bigint,
          coalesce(v_movement->>'reason','Perte'),
          jsonb_build_object('unit',v_movement->>'unit','comment',v_movement->>'lossComment',
            'declared_product_id',v_movement->>'declaredProductId',
            'declared_product_name',v_movement->>'declaredProductName',
            'loss_reason',v_movement->>'lossReason')
        ) on conflict (restaurant_id,source_event_id) do nothing;
      end if;
    end loop;
  end if;
  return new;
end;
$function$
