-- Atomically commit an employee PAD order, its stock movements and table state.
-- Depends on 20261231130000_atlas_atomic_stock_movement_ledger.sql.
create or replace function public.atlas_commit_employee_order(
  p_restaurant_id uuid,
  p_actor_invite_id text,
  p_owner_invite_id text,
  p_session_id text,
  p_order jsonb,
  p_remaining_items jsonb,
  p_movements jsonb
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_state public.restaurant_app_state%rowtype;
  v_payload jsonb;
  v_sessions jsonb;
  v_owner_id text;
  v_owner_session jsonb;
  v_tables jsonb;
  v_table jsonb;
  v_table_index integer := -1;
  v_order_id text;
  v_existing_order jsonb;
  v_service_orders jsonb;
  v_result jsonb;
  v_now text := to_char(clock_timestamp() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  v_entry jsonb;
  v_entries jsonb;
  v_expected_movements jsonb := '{}'::jsonb;
  v_submitted_movements jsonb := '{}'::jsonb;
  v_expected_line_movements jsonb := '{}'::jsonb;
  v_submitted_line_movements jsonb := '{}'::jsonb;
  v_direct_product jsonb;
  v_direct_quantity numeric;
  v_line_deduction numeric;
  v_recipe jsonb;
  v_ingredient jsonb;
  v_stock_source jsonb;
  v_recipe_unit text;
  v_stock_unit text;
  v_required_product_id text;
  v_required_quantity numeric;
  v_declared_quantity numeric;
  v_expected_recipe jsonb;
  v_option_group jsonb;
  v_configured_option jsonb;
  v_selected_option jsonb;
  v_catalog_menu jsonb;
  v_catalog_option jsonb;
  v_catalog_price numeric;
  v_option_price numeric;
  v_menu_step jsonb;
  v_menu_step_product jsonb;
  v_menu_selection jsonb;
  v_menu_expected_supplement numeric;
  v_menu_actual_supplement numeric;
  v_menu_step_count integer;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'Service role required' using errcode='42501';
  end if;
  if p_restaurant_id is null
     or p_actor_invite_id !~ '^[A-Za-z0-9_-]{6,80}$'
     or p_session_id !~ '^session-[A-Za-z0-9_-]{4,100}$'
     or jsonb_typeof(p_order) is distinct from 'object'
     or jsonb_typeof(p_remaining_items) is distinct from 'array'
     or jsonb_typeof(p_movements) is distinct from 'array' then
    raise exception 'Invalid employee order request' using errcode='22023';
  end if;
  v_order_id := coalesce(p_order->>'id','');
  if v_order_id !~ '^ticket-[A-Za-z0-9_-]{6,80}$'
     or p_order->>'source' is distinct from 'employee-pad'
     or p_order->>'employeeSessionId' is distinct from p_session_id
     or jsonb_typeof(p_order->'items') is distinct from 'array' then
    raise exception 'Invalid employee order payload' using errcode='22023';
  end if;
  if jsonb_array_length(p_order->'items') < 1
     or jsonb_array_length(p_order->'items') > 100
     or jsonb_array_length(p_remaining_items) > 300 then
    raise exception 'Employee order item limit exceeded' using errcode='22023';
  end if;

  select * into v_state
  from public.restaurant_app_state
  where restaurant_id=p_restaurant_id
  for update;
  if not found then raise exception 'Restaurant state not found' using errcode='P0002'; end if;

  v_payload := coalesce(v_state.payload,'{}'::jsonb);
  if coalesce(v_payload#>>array['employeeInvitations',p_actor_invite_id,'accessEnabled'],'true')='false' then
    raise exception 'Employee access disabled' using errcode='42501';
  end if;
  if (v_payload#>array['employeeInvitations',p_actor_invite_id]) is null then
    raise exception 'Employee invitation not found' using errcode='42501';
  end if;

  -- Validate prices against the restaurant catalog instead of trusting
  -- client-submitted PAD ticket values. This protects both normal products
  -- and configured option surcharges before the order is persisted.
  for v_entry in select value from jsonb_array_elements(p_order->'items')
  loop
    if coalesce(v_entry->>'menuChild','false')='true' then
      -- Menu child rows are priced through their parent menu and selected
      -- supplements; the standalone product's public price is not charged.
      null;
    elsif coalesce(v_entry->>'productId','') like 'menu:%' then
      select value into v_catalog_menu
      from jsonb_array_elements(coalesce(v_payload->'stockMenus','[]'::jsonb))
      where value->>'id'=substring(v_entry->>'productId' from 6)
      limit 1;
      if v_catalog_menu is null or v_catalog_menu->>'active'='false' then
        raise exception 'Order menu is not available in the catalog' using errcode='23514';
      end if;
      begin
        v_catalog_price := coalesce(nullif(v_catalog_menu->>'price','')::numeric,0);
        v_option_price := coalesce(nullif(v_entry->>'menuBasePrice','')::numeric,0);
      exception when others then
        raise exception 'Invalid menu catalog price' using errcode='22023';
      end;
      if abs(v_catalog_price-v_option_price)>0.000001 then
        raise exception 'Order menu base price does not match the catalog' using errcode='23514';
      end if;

      v_menu_actual_supplement := 0;
      for v_menu_selection in
        select value from jsonb_array_elements(coalesce(v_entry->'menuSelections','[]'::jsonb))
      loop
        select value into v_menu_step
        from jsonb_array_elements(coalesce(v_catalog_menu->'steps','[]'::jsonb))
        where (value->>'id'=v_menu_selection->>'stepId')
           or (value->>'name'=v_menu_selection->>'stepName')
           or (value->>'name'=v_menu_selection->>'stepName' and coalesce(nullif(value->>'stepIndex','')::integer,-1)=(v_menu_selection->>'stepIndex')::integer)
        limit 1;
        if v_menu_step is null then
          select value into v_menu_step
          from jsonb_array_elements(coalesce(v_catalog_menu->'steps','[]'::jsonb))
          with ordinality as steps(value,ord)
          where ord=(coalesce(nullif(v_menu_selection->>'stepIndex','')::integer,-1)+1)
          limit 1;
        end if;
        if v_menu_step is null then
          raise exception 'Order menu selection references an unknown step' using errcode='23514';
        end if;

        select value into v_menu_step_product
        from jsonb_array_elements(coalesce(v_menu_step->'products','[]'::jsonb))
        where (value->>'productId'=v_menu_selection->>'productId')
           or (
             coalesce(value->>'categoryId','')<>''
             and exists(
               select 1 from jsonb_array_elements(coalesce(v_payload->'stockProducts','[]'::jsonb)) category_product
               where category_product->>'id'=v_menu_selection->>'productId'
                 and category_product->>'categoryId'=value->>'categoryId'
             )
           )
        limit 1;
        if v_menu_step_product is null then
          raise exception 'Order menu selection is not allowed by the catalog step' using errcode='23514';
        end if;

        v_menu_expected_supplement := case
          when coalesce(v_menu_step_product->>'included','true')='false'
          then coalesce(nullif(v_menu_step_product->>'supplement','')::numeric,0)
          else 0 end;
        if abs(coalesce(nullif(v_menu_selection->>'supplement','')::numeric,0)-v_menu_expected_supplement)>0.000001 then
          raise exception 'Order menu supplement does not match the catalog' using errcode='23514';
        end if;
        v_menu_actual_supplement := v_menu_actual_supplement + v_menu_expected_supplement;
        for v_selected_option in
          select value from jsonb_array_elements(coalesce(v_menu_selection->'options','[]'::jsonb))
        loop
          select option_value
          into v_catalog_option
          from jsonb_array_elements(coalesce(v_payload->'optionGroups','[]'::jsonb)) option_group
          cross join lateral jsonb_array_elements(coalesce(option_group->'options','[]'::jsonb)) option_value
          where option_value->>'id'=v_selected_option->>'id'
          limit 1;
          if v_catalog_option is null then
            raise exception 'Order menu contains an option missing from the catalog' using errcode='23514';
          end if;
          v_menu_actual_supplement := v_menu_actual_supplement
            + coalesce(nullif(v_catalog_option->>'price','')::numeric,0);
        end loop;
      end loop;

      for v_menu_step in
        select value from jsonb_array_elements(coalesce(v_catalog_menu->'steps','[]'::jsonb))
        with ordinality as menu_steps(value,ord)
      loop
        select count(*) into v_menu_step_count
        from jsonb_array_elements(coalesce(v_entry->'menuSelections','[]'::jsonb)) selected
        where coalesce(nullif(selected->>'stepIndex','')::integer,-1)
          = (select ord-1 from jsonb_array_elements(coalesce(v_catalog_menu->'steps','[]'::jsonb))
             with ordinality as indexed_steps(value,ord)
             where value=v_menu_step limit 1);
        if v_menu_step_count < coalesce(nullif(v_menu_step->>'min','')::integer,0)
           or v_menu_step_count > coalesce(nullif(v_menu_step->>'max','')::integer,2147483647) then
          raise exception 'Order menu selection count violates catalog step limits' using errcode='23514';
        end if;
      end loop;

      if abs(v_menu_actual_supplement-coalesce(nullif(v_entry->>'menuSupplementTotal','')::numeric,0))>0.000001
         or abs(coalesce(nullif(v_entry->>'price','')::numeric,0)-(v_catalog_price+v_menu_actual_supplement))>0.000001 then
        raise exception 'Order menu total does not match its catalog composition' using errcode='23514';
      end if;
    else
      select value into v_direct_product
      from jsonb_array_elements(coalesce(v_payload->'stockProducts','[]'::jsonb))
      where value->>'id'=v_entry->>'productId'
      limit 1;
      if v_direct_product is not null then
        begin
          v_catalog_price := coalesce(nullif(v_direct_product->>'price','')::numeric,0);
          v_option_price := coalesce(nullif(v_entry->>'price','')::numeric,0);
        exception when others then
          raise exception 'Invalid product catalog price' using errcode='22023';
        end;
        if abs(v_catalog_price-v_option_price)>0.000001 then
          raise exception 'Order product price does not match the catalog' using errcode='23514';
        end if;
      end if;
    end if;

    for v_selected_option in
      select value from jsonb_array_elements(coalesce(v_entry->'options','[]'::jsonb))
    loop
      select option_value
      into v_catalog_option
      from jsonb_array_elements(coalesce(v_payload->'optionGroups','[]'::jsonb)) option_group
      cross join lateral jsonb_array_elements(coalesce(option_group->'options','[]'::jsonb)) option_value
      where option_value->>'id'=v_selected_option->>'id'
      limit 1;
      if v_catalog_option is null then
        raise exception 'Order contains an option missing from the catalog' using errcode='23514';
      end if;
      begin
        v_catalog_price := coalesce(nullif(v_catalog_option->>'price','')::numeric,0);
        v_option_price := coalesce(nullif(v_selected_option->>'price','')::numeric,0);
      exception when others then
        raise exception 'Invalid option catalog price' using errcode='22023';
      end;
      if abs(v_catalog_price-v_option_price)>0.000001 then
        raise exception 'Order option price does not match the catalog' using errcode='23514';
      end if;
    end loop;
  end loop;

  -- A menu child row must correspond to a selection on a parent menu
  -- in the same ticket; clients cannot append arbitrary free menu children.
  if exists(
    select 1
    from jsonb_array_elements(p_order->'items') child
    where coalesce(child->>'menuChild','false')='true'
      and not exists(
        select 1
        from jsonb_array_elements(p_order->'items') parent
        cross join lateral jsonb_array_elements(coalesce(parent->'menuSelections','[]'::jsonb)) selected
        where coalesce(parent->>'menuParent','false')='true'
          and parent->>'menuId'=substring(parent->>'productId' from 6)
          and selected->>'productId'=child->>'productId'
          and coalesce(nullif(selected->>'stepIndex','')::integer,-1)
            = coalesce(nullif(child->>'menuStepIndex','')::integer,-2)
          and (
            coalesce(child->>'menuInstanceId','')=''
            or parent->>'menuInstanceId'=child->>'menuInstanceId'
          )
          and (
            coalesce(child->>'menuParentLineId','')=''
            or parent->>'lineId'=child->>'menuParentLineId'
          )
      )
      and not exists(
        select 1
        from jsonb_array_elements(coalesce(v_payload->'serviceOrders','[]'::jsonb)) prior_order
        cross join lateral jsonb_array_elements(coalesce(prior_order->'items','[]'::jsonb)) parent
        cross join lateral jsonb_array_elements(coalesce(parent->'menuSelections','[]'::jsonb)) selected
        where prior_order->>'employeeSessionId'=p_session_id
          and coalesce(parent->>'menuParent','false')='true'
          and parent->>'menuId'=substring(parent->>'productId' from 6)
          and selected->>'productId'=child->>'productId'
          and coalesce(nullif(selected->>'stepIndex','')::integer,-1)
            = coalesce(nullif(child->>'menuStepIndex','')::integer,-2)
          and coalesce(child->>'menuInstanceId','')<>''
          and parent->>'menuInstanceId'=child->>'menuInstanceId'
          and coalesce(child->>'menuParentLineId','')<>''
          and parent->>'lineId'=child->>'menuParentLineId'
      )
  ) then
    raise exception 'Order menu child does not match a selected menu composition' using errcode='23514';
  end if;

  -- The server accepts stock movements only when their exact product totals
  -- are declared by the order lines themselves. This prevents a PAD client
  -- from attaching unrelated product movements to an otherwise valid ticket.
  if exists(
    select 1
    from jsonb_array_elements(p_order->'items') item
    where jsonb_typeof(coalesce(item->'stockDeductions','[]'::jsonb)) is distinct from 'array'
  ) then
    raise exception 'Invalid order stock deductions' using errcode='22023';
  end if;
  begin
    select coalesce(jsonb_object_agg(product_id,quantity),'{}'::jsonb)
    into v_expected_movements
    from (
      select entry->>'productId' as product_id,
        sum((entry->>'quantity')::numeric) as quantity
      from jsonb_array_elements(p_order->'items') item
      cross join lateral jsonb_array_elements(coalesce(item->'stockDeductions','[]'::jsonb)) entry
      group by entry->>'productId'
    ) expected
    where product_id is not null and product_id<>'';

    if exists(
      select 1
      from jsonb_array_elements(p_order->'items') item
      cross join lateral jsonb_array_elements(coalesce(item->'stockDeductions','[]'::jsonb)) entry
      where jsonb_typeof(entry) is distinct from 'object'
         or coalesce(entry->>'productId','')=''
         or coalesce((entry->>'quantity')::numeric,0)<=0
    ) then
      raise exception 'Invalid order stock deduction entry' using errcode='22023';
    end if;

    if exists(
      select 1
      from jsonb_array_elements(p_order->'items') item
      cross join lateral jsonb_array_elements(coalesce(item->'stockDeductions','[]'::jsonb)) entry
      where not (
        entry->>'productId'=item->>'productId'
        or exists(
          select 1
          from jsonb_array_elements(coalesce(v_payload->'stockProducts','[]'::jsonb)) source
          where source->>'id'=item->>'productId'
            and (
              source->>'stockSourceBottleProductId'=entry->>'productId'
              or source->>'wineSourceProductId'=entry->>'productId'
              or source->>'stockSourceKegProductId'=entry->>'productId'
            )
        )
        or exists(
          select 1
          from jsonb_array_elements(coalesce(v_payload->'stockProducts','[]'::jsonb)) source
          cross join lateral jsonb_array_elements(coalesce(source->'recipeIngredients','[]'::jsonb)) recipe
          where source->>'id'=item->>'productId'
            and (
              recipe->>'productId'=entry->>'productId'
              or exists(
                select 1
                from jsonb_array_elements(coalesce(v_payload->'stockProducts','[]'::jsonb)) ingredient
                where ingredient->>'id'=recipe->>'productId'
                  and (
                    ingredient->>'stockSourceBottleProductId'=entry->>'productId'
                    or ingredient->>'wineSourceProductId'=entry->>'productId'
                    or ingredient->>'stockSourceKegProductId'=entry->>'productId'
                  )
              )
            )
        )
        or exists(
          select 1
          from jsonb_array_elements(coalesce(v_payload->'optionGroups','[]'::jsonb)) option_group
          cross join lateral jsonb_array_elements(coalesce(option_group->'options','[]'::jsonb)) configured_option
          where configured_option->>'stockProductId'=entry->>'productId'
            and exists(
              select 1
              from jsonb_array_elements(coalesce(item->'options','[]'::jsonb)) selected_option
              where selected_option->>'id'=configured_option->>'id'
                and selected_option->>'stockProductId'=configured_option->>'stockProductId'
            )
        )
      )
    ) then
      raise exception 'Order stock deduction is unrelated to its product line' using errcode='23514';
    end if;

    if exists(
      select 1 from jsonb_array_elements(p_movements) movement
      where movement->>'reason' is distinct from 'order'
         or movement#>>'{metadata,orderId}' is distinct from v_order_id
         or coalesce((movement->>'quantityChange')::numeric,0)>=0
    ) then
      raise exception 'Stock movement is not bound to this order' using errcode='23514';
    end if;

    select coalesce(jsonb_object_agg(product_id,quantity),'{}'::jsonb)
    into v_submitted_movements
    from (
      select value->>'productId' as product_id,
        sum(-(value->>'quantityChange')::numeric) as quantity
      from jsonb_array_elements(p_movements)
      group by value->>'productId'
    ) submitted
    where product_id is not null and product_id<>'';
  exception when others then
    if sqlstate='22023' or sqlstate='23514' then raise; end if;
    raise exception 'Invalid order stock movement quantities' using errcode='22023';
  end;

  if v_submitted_movements is distinct from v_expected_movements then
    raise exception 'Stock movements do not match order line deductions' using errcode='23514';
  end if;

  -- Product totals alone are insufficient for a partial item cancellation:
  -- bind every ledger movement to one exact ticket line and compare the
  -- submitted per-line/product totals with the persisted order composition.
  if exists(
    select 1
    from jsonb_array_elements(p_order->'items') item
    where coalesce(item->>'lineId','')=''
       or (
         select count(*) from jsonb_array_elements(p_order->'items') duplicate_item
         where duplicate_item->>'lineId'=item->>'lineId'
       )<>1
  ) then
    raise exception 'Order line identifiers must be present and unique' using errcode='23514';
  end if;

  select coalesce(jsonb_object_agg(line_product_key,quantity),'{}'::jsonb)
  into v_expected_line_movements
  from (
    select (item->>'lineId')||'|'||(entry->>'productId') as line_product_key,
      sum((entry->>'quantity')::numeric) as quantity
    from jsonb_array_elements(p_order->'items') item
    cross join lateral jsonb_array_elements(coalesce(item->'stockDeductions','[]'::jsonb)) entry
    group by item->>'lineId',entry->>'productId'
  ) expected_lines;

  select coalesce(jsonb_object_agg(line_product_key,quantity),'{}'::jsonb)
  into v_submitted_line_movements
  from (
    select (value#>>'{metadata,lineId}')||'|'||(value->>'productId') as line_product_key,
      sum(-(value->>'quantityChange')::numeric) as quantity
    from jsonb_array_elements(p_movements)
    group by value#>>'{metadata,lineId}',value->>'productId'
  ) submitted_lines;

  if exists(
    select 1 from jsonb_array_elements(p_movements) movement
    where coalesce(movement#>>'{metadata,lineId}','')=''
       or not exists(
         select 1 from jsonb_array_elements(p_order->'items') item
         where item->>'lineId'=movement#>>'{metadata,lineId}'
       )
  ) or v_submitted_line_movements is distinct from v_expected_line_movements then
    raise exception 'Stock movements do not match exact order line deductions' using errcode='23514';
  end if;

  -- For ordinary stock products without a recipe or linked bottle/keg source,
  -- the line must declare at least its full ordered quantity as a base deduction.
  -- This prevents a modified PAD client from sending a real stock item with
  -- an empty (or under-reported) deduction list and silently bypassing stock.
  for v_entry in select value from jsonb_array_elements(p_order->'items')
  loop
    select value into v_direct_product
    from jsonb_array_elements(coalesce(v_payload->'stockProducts','[]'::jsonb))
    where value->>'id'=v_entry->>'productId'
    limit 1;

    if v_direct_product is not null
       and jsonb_array_length(coalesce(v_direct_product->'recipeIngredients','[]'::jsonb))=0
       and coalesce(v_direct_product->>'stockSourceBottleProductId','')=''
       and coalesce(v_direct_product->>'wineSourceProductId','')=''
       and coalesce(v_direct_product->>'stockSourceKegProductId','')='' then
      begin
        v_direct_quantity := (v_entry->>'quantity')::numeric;
        select coalesce(sum((deduction->>'quantity')::numeric),0)
        into v_line_deduction
        from jsonb_array_elements(coalesce(v_entry->'stockDeductions','[]'::jsonb)) deduction
        where deduction->>'productId'=v_entry->>'productId';
      exception when others then
        raise exception 'Invalid direct stock deduction quantity' using errcode='22023';
      end;
      if v_direct_quantity<=0 or v_line_deduction<v_direct_quantity then
        raise exception 'Order line under-reports its direct stock deduction' using errcode='23514';
      end if;
    end if;
  end loop;

  -- Linked bottle and keg products must declare the exact source-container
  -- quantity required by the persisted serving configuration. Without this
  -- check, a modified PAD could send a pour with zero bottle/keg deduction.
  for v_entry in select value from jsonb_array_elements(p_order->'items')
  loop
    select value into v_direct_product
    from jsonb_array_elements(coalesce(v_payload->'stockProducts','[]'::jsonb))
    where value->>'id'=v_entry->>'productId' limit 1;
    if v_direct_product is null
       or jsonb_array_length(coalesce(v_direct_product->'recipeIngredients','[]'::jsonb))>0 then
      continue;
    end if;

    v_required_product_id := coalesce(
      nullif(v_direct_product->>'stockSourceKegProductId',''),
      nullif(v_direct_product->>'stockSourceBottleProductId',''),
      nullif(v_direct_product->>'wineSourceProductId',''),''
    );
    if v_required_product_id='' then continue; end if;

    select value into v_stock_source
    from jsonb_array_elements(coalesce(v_payload->'stockProducts','[]'::jsonb))
    where value->>'id'=v_required_product_id limit 1;
    if v_stock_source is null then
      raise exception 'Linked bottle or keg stock source not found' using errcode='23514';
    end if;

    if coalesce(nullif(v_direct_product->>'servingVolumeCl','')::numeric,0)<=0 then
      raise exception 'Invalid linked product serving volume' using errcode='23514';
    end if;
    if coalesce(nullif(v_direct_product->>'stockSourceKegProductId',''),'')<>'' then
      if coalesce(nullif(v_stock_source->>'kegVolumeL','')::numeric,0)<=0 then
        raise exception 'Invalid linked keg volume' using errcode='23514';
      end if;
    elsif coalesce(nullif(v_stock_source->>'bottleVolumeCl','')::numeric,0)<=0 then
      raise exception 'Invalid linked bottle volume' using errcode='23514';
    end if;

    begin
      v_direct_quantity := (v_entry->>'quantity')::numeric;
      if coalesce(nullif(v_direct_product->>'stockSourceKegProductId',''),'')<>'' then
        v_required_quantity := v_direct_quantity
          * (v_direct_product->>'servingVolumeCl')::numeric / 100
          / (v_stock_source->>'kegVolumeL')::numeric;
      else
        v_required_quantity := v_direct_quantity
          * (v_direct_product->>'servingVolumeCl')::numeric
          / (v_stock_source->>'bottleVolumeCl')::numeric;
      end if;
    exception when others then
      raise exception 'Invalid linked bottle or keg serving configuration' using errcode='22023';
    end;

    if v_direct_quantity is null or v_required_quantity is null
       or v_direct_quantity<=0 or v_required_quantity<=0
       or v_direct_quantity::text in ('NaN','Infinity','-Infinity')
       or v_required_quantity::text in ('NaN','Infinity','-Infinity') then
      raise exception 'Invalid linked bottle or keg deduction quantity' using errcode='22023';
    end if;
    if coalesce(nullif(v_direct_product->>'stockSourceKegProductId',''),'')<>''
       and coalesce(nullif(v_stock_source->>'kegVolumeL','')::numeric,0)<=0 then
      raise exception 'Invalid linked keg volume' using errcode='23514';
    elsif coalesce(nullif(v_direct_product->>'stockSourceKegProductId',''),'')=''
       and coalesce(nullif(v_stock_source->>'bottleVolumeCl','')::numeric,0)<=0 then
      raise exception 'Invalid linked bottle volume' using errcode='23514';
    end if;

    select coalesce(sum((deduction->>'quantity')::numeric),0)
    into v_declared_quantity
    from jsonb_array_elements(coalesce(v_entry->'stockDeductions','[]'::jsonb)) deduction
    where deduction->>'productId'=v_required_product_id;
    if v_declared_quantity + 0.000001 < v_required_quantity then
      raise exception 'Order line under-reports linked bottle or keg stock deduction' using errcode='23514';
    end if;
  end loop;

  -- Recompute recipe ingredient requirements from the restaurant's persisted
  -- recipe configuration. Client-provided recipeStockDeductions are not trusted.
  for v_entry in select value from jsonb_array_elements(p_order->'items')
  loop
    select value into v_direct_product
    from jsonb_array_elements(coalesce(v_payload->'stockProducts','[]'::jsonb))
    where value->>'id'=v_entry->>'productId' limit 1;
    if v_direct_product is null or jsonb_typeof(v_direct_product->'recipeIngredients') is distinct from 'array'
       or jsonb_array_length(coalesce(v_direct_product->'recipeIngredients','[]'::jsonb))=0 then
      continue;
    end if;
    begin
      v_direct_quantity := (v_entry->>'quantity')::numeric;
    exception when others then
      raise exception 'Invalid recipe order quantity' using errcode='22023';
    end;
    if v_direct_quantity<=0 then raise exception 'Invalid recipe order quantity' using errcode='22023'; end if;

    v_expected_recipe := '{}'::jsonb;
    for v_recipe in select value from jsonb_array_elements(v_direct_product->'recipeIngredients')
    loop
      select value into v_ingredient
      from jsonb_array_elements(coalesce(v_payload->'stockProducts','[]'::jsonb))
      where value->>'id'=v_recipe->>'productId' limit 1;
      if v_ingredient is null then raise exception 'Recipe ingredient not found' using errcode='23514'; end if;
      begin
        v_required_quantity := (v_recipe->>'quantity')::numeric * v_direct_quantity;
      exception when others then
        raise exception 'Invalid recipe ingredient quantity' using errcode='22023';
      end;
      v_recipe_unit := lower(coalesce(nullif(v_recipe->>'unit',''),nullif(v_ingredient->>'unit',''),'unité'));
      v_stock_unit := lower(coalesce(nullif(v_ingredient->>'unit',''),'unité'));
      if v_required_quantity<=0 then raise exception 'Invalid recipe ingredient quantity' using errcode='22023'; end if;

      if v_recipe_unit in ('cl','ml') and coalesce(nullif(v_ingredient->>'bottleVolumeCl','')::numeric,0)>0 then
        v_required_quantity := (case when v_recipe_unit='ml' then v_required_quantity/10 else v_required_quantity end) / (v_ingredient->>'bottleVolumeCl')::numeric;
      elsif v_recipe_unit in ('cl','ml') and v_stock_unit='l' then
        v_required_quantity := v_required_quantity / case when v_recipe_unit='ml' then 1000 else 100 end;
      elsif coalesce(nullif(v_ingredient->>'kegVolumeL','')::numeric,0)>0 and v_recipe_unit in ('l','cl','ml') then
        v_required_quantity := v_required_quantity / (case when v_recipe_unit='l' then 1 when v_recipe_unit='cl' then 100 else 1000 end) / (v_ingredient->>'kegVolumeL')::numeric;
      elsif v_recipe_unit<>v_stock_unit and not (v_recipe_unit in ('unité','dose','portion') and v_recipe_unit=v_stock_unit) then
        raise exception 'Unsupported recipe ingredient unit conversion' using errcode='23514';
      end if;

      v_required_product_id := v_ingredient->>'id';
      if coalesce(v_ingredient->>'stockSourceBottleProductId',v_ingredient->>'wineSourceProductId','')<>'' then
        v_required_product_id := coalesce(nullif(v_ingredient->>'stockSourceBottleProductId',''),nullif(v_ingredient->>'wineSourceProductId',''));
        select value into v_stock_source from jsonb_array_elements(coalesce(v_payload->'stockProducts','[]'::jsonb)) where value->>'id'=v_required_product_id limit 1;
        if v_stock_source is null or coalesce(nullif(v_stock_source->>'bottleVolumeCl','')::numeric,0)<=0 or coalesce(nullif(v_ingredient->>'servingVolumeCl','')::numeric,0)<=0 then
          raise exception 'Invalid recipe bottle conversion' using errcode='23514';
        end if;
        v_required_quantity := v_required_quantity * (v_ingredient->>'servingVolumeCl')::numeric / (v_stock_source->>'bottleVolumeCl')::numeric;
      elsif coalesce(v_ingredient->>'stockSourceKegProductId','')<>'' then
        v_required_product_id := v_ingredient->>'stockSourceKegProductId';
        select value into v_stock_source from jsonb_array_elements(coalesce(v_payload->'stockProducts','[]'::jsonb)) where value->>'id'=v_required_product_id limit 1;
        if v_stock_source is null or coalesce(nullif(v_stock_source->>'kegVolumeL','')::numeric,0)<=0 or coalesce(nullif(v_ingredient->>'servingVolumeCl','')::numeric,0)<=0 then
          raise exception 'Invalid recipe keg conversion' using errcode='23514';
        end if;
        v_required_quantity := v_required_quantity * (v_ingredient->>'servingVolumeCl')::numeric / 100 / (v_stock_source->>'kegVolumeL')::numeric;
      end if;

      v_expected_recipe := jsonb_set(
        v_expected_recipe,
        array[v_required_product_id],
        to_jsonb(coalesce(nullif(v_expected_recipe->>v_required_product_id,'')::numeric,0)+v_required_quantity),
        true
      );
    end loop;
    -- Multiple recipe entries may consume the same stock product. Aggregate
    -- their converted requirements before comparing with the declared ledger.
    for v_required_product_id,v_required_quantity in
      select key,(value#>>'{}')::numeric from jsonb_each(v_expected_recipe)
    loop
      select coalesce(sum((deduction->>'quantity')::numeric),0) into v_declared_quantity
      from jsonb_array_elements(coalesce(v_entry->'stockDeductions','[]'::jsonb)) deduction
      where deduction->>'productId'=v_required_product_id;
      if v_declared_quantity + 0.000001 < v_required_quantity then
        raise exception 'Order line under-reports recipe ingredient stock deduction' using errcode='23514';
      end if;
    end loop;
  end loop;

  -- Option stock quantities and product links are also taken from the saved
  -- option-group configuration, never from mutable PAD option properties.
  for v_entry in select value from jsonb_array_elements(p_order->'items')
  loop
    for v_selected_option in select value from jsonb_array_elements(coalesce(v_entry->'options','[]'::jsonb))
    loop
      select og.value into v_option_group
      from jsonb_array_elements(coalesce(v_payload->'optionGroups','[]'::jsonb)) og(value)
      cross join lateral jsonb_array_elements(coalesce(og.value->'options','[]'::jsonb)) opt(value)
      where opt.value->>'id'=v_selected_option->>'id'
        and (coalesce(v_selected_option->>'groupId','')='' or og.value->>'id'=v_selected_option->>'groupId')
        and opt.value->>'stockProductId' is not null
      limit 1;
      if v_option_group is null then continue; end if;
      select opt.value into v_configured_option
      from jsonb_array_elements(coalesce(v_option_group->'options','[]'::jsonb)) opt(value)
      where opt.value->>'id'=v_selected_option->>'id' limit 1;
      v_required_product_id := coalesce(v_configured_option->>'stockProductId','');
      if v_required_product_id='' then continue; end if;
      begin
        v_required_quantity := coalesce(nullif(v_configured_option->>'stockQuantity','')::numeric,1) * (v_entry->>'quantity')::numeric;
      exception when others then
        raise exception 'Invalid configured option stock quantity' using errcode='22023';
      end;
      select coalesce(sum((deduction->>'quantity')::numeric),0) into v_declared_quantity
      from jsonb_array_elements(coalesce(v_entry->'stockDeductions','[]'::jsonb)) deduction
      where deduction->>'productId'=v_required_product_id;
      if v_declared_quantity + 0.000001 < v_required_quantity then
        raise exception 'Order line under-reports option stock deduction' using errcode='23514';
      end if;
    end loop;
  end loop;

  v_sessions := case when jsonb_typeof(v_payload->'employeePadSessionsByEmployee')='object'
    then v_payload->'employeePadSessionsByEmployee' else '{}'::jsonb end;
  v_owner_id := coalesce(nullif(p_owner_invite_id,''),'');
  if v_owner_id<>'' and jsonb_typeof(v_sessions->v_owner_id)='object' then
    v_owner_session := v_sessions->v_owner_id;
    v_tables := case when jsonb_typeof(v_owner_session->'activeTables')='array'
      then v_owner_session->'activeTables' else '[]'::jsonb end;
    select ordinality::integer-1 into v_table_index
    from jsonb_array_elements(v_tables) with ordinality
    where value->>'id'=p_session_id limit 1;
    v_table_index := coalesce(v_table_index,-1);
  end if;
  if v_table_index<0 then
    v_owner_id := null;
    for v_owner_id,v_owner_session in select key,value from jsonb_each(v_sessions)
    loop
      v_table_index := -1;
      v_tables := case when jsonb_typeof(v_owner_session->'activeTables')='array'
        then v_owner_session->'activeTables' else '[]'::jsonb end;
      select ordinality::integer-1 into v_table_index
      from jsonb_array_elements(v_tables) with ordinality
      where value->>'id'=p_session_id limit 1;
      v_table_index := coalesce(v_table_index,-1);
      if v_table_index>=0 then
        exit;
      end if;
    end loop;
  end if;
  if v_owner_id is null or v_table_index<0 then
    raise exception 'Employee table not found' using errcode='P0002';
  end if;

  v_tables := v_owner_session->'activeTables';
  v_table := v_tables->v_table_index;
  if v_table->>'id' is distinct from p_session_id then
    raise exception 'Employee table ownership conflict' using errcode='40001';
  end if;

  v_service_orders := case when jsonb_typeof(v_payload->'serviceOrders')='array'
    then v_payload->'serviceOrders' else '[]'::jsonb end;
  select value into v_existing_order
  from jsonb_array_elements(v_service_orders)
  where value->>'id'=v_order_id limit 1;
  if v_existing_order is not null and v_existing_order is distinct from p_order then
    raise exception 'Order id reused with different content' using errcode='23505';
  end if;

  -- This nested function locks the same restaurant row, applies the ledger and
  -- updates stock in this transaction. Any later failure rolls all of it back.
  if jsonb_array_length(p_movements)=0 then
    v_result := jsonb_build_object('ok',true,'revision',v_state.revision,
      'applied_movement_ids','[]'::jsonb,'updated_products','[]'::jsonb,'replayed',true);
  else
    v_result := public.atlas_apply_stock_movements(p_restaurant_id,p_movements);
    -- The stock RPC updated the same row inside this transaction. Refresh its
    -- payload before writing the table/order fields, otherwise stale JSON would
    -- overwrite the stock deduction.
    select payload into v_payload
    from public.restaurant_app_state
    where restaurant_id=p_restaurant_id;
  end if;
  if v_existing_order is not null then
    if jsonb_array_length(coalesce(v_result->'applied_movement_ids','[]'::jsonb)) > 0 then
      raise exception 'Existing order cannot accept new stock movements' using errcode='23505';
    end if;
    return jsonb_build_object('ok',true,'orderId',v_order_id,'ownerInviteId',v_owner_id,
      'revision',v_state.revision,'replayed',true,'stock',v_result);
  end if;

  if v_existing_order is null then
    v_service_orders := jsonb_build_array(p_order) || v_service_orders;
  end if;

  if not exists (
    select 1 from jsonb_array_elements(coalesce(v_table->'sentOrders','[]'::jsonb))
    where value->>'id'=v_order_id
  ) then
    v_table := jsonb_set(v_table,'{sentOrders}',
      coalesce(v_table->'sentOrders','[]'::jsonb) || jsonb_build_array(p_order),true);
  end if;
  -- A committed order no longer needs its local retry envelope.
  v_table := v_table - 'pendingOrderCommit';
  v_table := jsonb_set(v_table,'{items}',p_remaining_items,true);
  v_table := jsonb_set(v_table,'{tableRevision}',to_jsonb(coalesce(nullif(v_table->>'tableRevision','')::bigint,0)+1),true);
  v_table := jsonb_set(v_table,'{updatedAt}',to_jsonb(v_now),true);
  v_tables := jsonb_set(v_tables,array[v_table_index::text],v_table,true);
  v_owner_session := jsonb_set(v_owner_session,'{activeTables}',v_tables,true);
  v_owner_session := jsonb_set(v_owner_session,'{updatedAt}',to_jsonb(v_now),true);
  v_sessions := jsonb_set(v_sessions,array[v_owner_id],v_owner_session,true);

  v_payload := jsonb_set(v_payload,'{employeePadSessionsByEmployee}',v_sessions,true);
  v_payload := jsonb_set(v_payload,'{serviceOrders}',v_service_orders,true);
  v_entries := (select coalesce(jsonb_agg(value),'[]'::jsonb) from jsonb_each(v_sessions));
  v_payload := jsonb_set(v_payload,'{employeePadSessions}',jsonb_build_object(
    'employee',case when jsonb_array_length(v_entries)=1 then v_entries->0->'employee' else 'null'::jsonb end,
    'activeTables',(select coalesce(jsonb_agg(t.value),'[]'::jsonb) from jsonb_array_elements(v_entries) e cross join lateral jsonb_array_elements(coalesce(e->'activeTables','[]'::jsonb)) t(value)),
    'completedOrders',(select coalesce(jsonb_agg(t.value),'[]'::jsonb) from jsonb_array_elements(v_entries) e cross join lateral jsonb_array_elements(coalesce(e->'completedOrders','[]'::jsonb)) t(value)),
    'updatedAt',v_now
  ),true);

  update public.restaurant_app_state
  set payload=v_payload, revision=revision+1, updated_at=clock_timestamp()
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'orderId',v_order_id,'ownerInviteId',v_owner_id,
    'revision',v_state.revision+case when jsonb_array_length(p_movements)>0 then 2 else 1 end,'replayed',false,'stock',v_result);
end;
$$;

revoke all on function public.atlas_commit_employee_order(uuid,text,text,text,jsonb,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.atlas_commit_employee_order(uuid,text,text,text,jsonb,jsonb,jsonb) to service_role;
