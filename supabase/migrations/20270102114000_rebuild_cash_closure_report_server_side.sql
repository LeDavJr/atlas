-- Build the cash closure report from the persisted payment ledger, not browser-supplied totals.
create or replace function public.atlas_close_cash_cycle(
  p_restaurant_id uuid,
  p_cycle_id text,
  p_record jsonb
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_state public.restaurant_app_state%rowtype;
  v_payload jsonb;
  v_cash jsonb;
  v_closings jsonb;
  v_existing jsonb;
  v_current_cycle_id text;
  v_started_at text;
  v_mode text;
  v_open_count integer := 0;
  v_now timestamptz := clock_timestamp();
  v_fund_cents bigint;
  v_cash_counted_cents bigint;
  v_cash_received_cents bigint := 0;
  v_revenue_cents bigint := 0;
  v_tips_cents bigint := 0;
  v_variance_cents bigint := 0;
  v_transaction_count integer := 0;
  v_payments jsonb := '{}'::jsonb;
  v_transactions jsonb := '[]'::jsonb;
  v_denominations jsonb := '{}'::jsonb;
  v_denom_total bigint := 0;
  v_denom_key text;
  v_denom_qty text;
  v_reason text;
  v_record jsonb;
begin
  if (select auth.uid()) is null then
    raise exception 'Authentication required' using errcode='42501';
  end if;
  if p_restaurant_id is null or nullif(btrim(coalesce(p_cycle_id,'')),'') is null
     or jsonb_typeof(p_record) is distinct from 'object'
     or nullif(btrim(coalesce(p_record->>'id','')),'') is null
     or length(p_record->>'id') > 160
     or p_record->>'id' !~ '^[A-Za-z0-9_-]+$'
     or p_record->>'cycleId' is distinct from p_cycle_id then
    raise exception 'Invalid cash closure record' using errcode='22023';
  end if;
  if not private.has_restaurant_role(p_restaurant_id,array['owner','manager']::text[]) then
    raise exception 'Cash closure permission denied' using errcode='42501';
  end if;

  select * into v_state
  from public.restaurant_app_state
  where restaurant_id=p_restaurant_id
  for update;
  if not found then
    raise exception 'Restaurant state not found' using errcode='P0002';
  end if;
  v_payload:=coalesce(v_state.payload,'{}'::jsonb);
  v_cash:=case when jsonb_typeof(v_payload->'cashRegister')='object' then v_payload->'cashRegister' else '{}'::jsonb end;
  v_closings:=case when jsonb_typeof(v_cash->'closings')='array' then v_cash->'closings' else '[]'::jsonb end;

  select value into v_existing
  from jsonb_array_elements(v_closings)
  where value->>'cycleId'=p_cycle_id
  limit 1;
  if v_existing is not null then
    return jsonb_build_object('ok',true,'closed',false,'alreadyClosed',true,
      'record',v_existing,'payload',v_payload,'revision',v_state.revision);
  end if;

  v_current_cycle_id:=v_cash#>>'{currentCycle,id}';
  if v_current_cycle_id is distinct from p_cycle_id then
    raise exception 'Cash cycle changed or already closed' using errcode='40001';
  end if;
  v_started_at:=v_cash#>>'{currentCycle,startedAt}';
  if nullif(v_started_at,'') is null or not pg_input_is_valid(v_started_at,'timestamptz') then
    raise exception 'Cash cycle start is missing or invalid' using errcode='22023';
  end if;

  if jsonb_typeof(v_payload#>'{employeePadSessions,activeTables}')='array' then
    v_open_count:=v_open_count+jsonb_array_length(v_payload#>'{employeePadSessions,activeTables}');
  end if;
  select v_open_count+coalesce(sum(
    case when jsonb_typeof(value->'activeTables')='array'
      then jsonb_array_length(value->'activeTables') else 0 end
  ),0)::integer
  into v_open_count
  from jsonb_each(case when jsonb_typeof(v_payload->'employeePadSessionsByEmployee')='object'
    then v_payload->'employeePadSessionsByEmployee' else '{}'::jsonb end);
  if v_open_count>0 then
    raise exception 'Cannot close cash cycle while tables are open' using errcode='23514';
  end if;

  if exists (
    select 1 from jsonb_array_elements(v_closings) item
    where item->>'id'=p_record->>'id'
  ) then
    raise exception 'Cash closure record id already exists' using errcode='23505';
  end if;

  if coalesce(p_record->>'cashCountedCents','') !~ '^(0|[1-9][0-9]{0,11})$' then
    raise exception 'Invalid counted cash amount' using errcode='22023';
  end if;
  v_cash_counted_cents:=(p_record->>'cashCountedCents')::bigint;
  if v_cash_counted_cents>100000000000 then
    raise exception 'Counted cash amount is too large' using errcode='22023';
  end if;

  if p_record ? 'fundCents' then
    if coalesce(p_record->>'fundCents','') !~ '^(0|[1-9][0-9]{0,11})$' then
      raise exception 'Invalid cash fund amount' using errcode='22023';
    end if;
    v_fund_cents:=(p_record->>'fundCents')::bigint;
  else
    if coalesce(v_cash#>>'{currentCycle,fundCents}','') ~ '^(0|[1-9][0-9]{0,11})$' then
      v_fund_cents:=(v_cash#>>'{currentCycle,fundCents}')::bigint;
    else
      v_fund_cents:=0;
    end if;
  end if;
  if v_fund_cents>100000000000 then
    raise exception 'Cash fund amount is too large' using errcode='22023';
  end if;

  if p_record ? 'denominations' and jsonb_typeof(p_record->'denominations') is distinct from 'object' then
    raise exception 'Invalid cash denominations' using errcode='22023';
  end if;
  v_denominations:=case when jsonb_typeof(p_record->'denominations')='object' then p_record->'denominations' else '{}'::jsonb end;
  for v_denom_key,v_denom_qty in select key,value from jsonb_each_text(v_denominations) loop
    if v_denom_key not in ('50000','20000','10000','5000','2000','1000','500','200','100','50','20','10','5','2','1')
       or v_denom_qty !~ '^(0|[1-9][0-9]{0,5})$' then
      raise exception 'Invalid cash denomination count' using errcode='22023';
    end if;
    v_denom_total:=v_denom_total+v_denom_key::bigint*v_denom_qty::bigint;
  end loop;
  if v_denominations<>'{}'::jsonb and v_denom_total<>v_cash_counted_cents then
    raise exception 'Cash denomination total does not match counted cash' using errcode='22023';
  end if;

  v_reason:=left(coalesce(p_record->>'reason',''),2000);
  v_mode:=case when v_cash#>>'{settings,closureMode}'='daily' then 'daily' else 'service' end;

  -- The archive is preferred; completed-order snapshots are a fallback for
  -- older tables closed before the independent archive was introduced.
  with raw_transactions as (
    select tx.value as transaction,1 as source_priority,
      coalesce(tx.value->>'tableName','—') as table_name
    from jsonb_array_elements(case when jsonb_typeof(v_cash->'paymentArchive')='array'
      then v_cash->'paymentArchive' else '[]'::jsonb end) tx
    union all
    select tx.value,2,coalesce(completed.value->>'tableName','—')
    from jsonb_each(case when jsonb_typeof(v_payload->'employeePadSessionsByEmployee')='object'
      then v_payload->'employeePadSessionsByEmployee' else '{}'::jsonb end) owners
    cross join lateral jsonb_array_elements(case when jsonb_typeof(owners.value->'completedOrders')='array'
      then owners.value->'completedOrders' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
    union all
    select tx.value,3,coalesce(completed.value->>'tableName','—')
    from jsonb_array_elements(case when jsonb_typeof(v_payload#>'{employeePadSessions,completedOrders}')='array'
      then v_payload#>'{employeePadSessions,completedOrders}' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
  ), deduplicated as (
    select distinct on (transaction->>'id') transaction,table_name
    from raw_transactions
    where nullif(btrim(transaction->>'id'),'') is not null
    order by transaction->>'id',source_priority
  ), eligible as (
    select transaction,table_name,transaction->>'id' as id,
      transaction->>'method' as method,
      case when coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and pg_input_is_valid(transaction->>'createdAt','timestamptz')
      and (transaction->>'createdAt')::timestamptz >= v_started_at::timestamptz
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then
      v_fund_cents:=(v_cash#>>'{currentCycle,fundCents}')::bigint;
    else
      v_fund_cents:=0;
    end if;
  end if;
  if v_fund_cents>100000000000 then
    raise exception 'Cash fund amount is too large' using errcode='22023';
  end if;

  if p_record ? 'denominations' and jsonb_typeof(p_record->'denominations') is distinct from 'object' then
    raise exception 'Invalid cash denominations' using errcode='22023';
  end if;
  v_denominations:=case when jsonb_typeof(p_record->'denominations')='object' then p_record->'denominations' else '{}'::jsonb end;
  for v_denom_key,v_denom_qty in select key,value from jsonb_each_text(v_denominations) loop
    if v_denom_key not in ('50000','20000','10000','5000','2000','1000','500','200','100','50','20','10','5','2','1')
       or v_denom_qty !~ '^(0|[1-9][0-9]{0,5})$' then
      raise exception 'Invalid cash denomination count' using errcode='22023';
    end if;
    v_denom_total:=v_denom_total+v_denom_key::bigint*v_denom_qty::bigint;
  end loop;
  if v_denominations<>'{}'::jsonb and v_denom_total<>v_cash_counted_cents then
    raise exception 'Cash denomination total does not match counted cash' using errcode='22023';
  end if;

  v_reason:=left(coalesce(p_record->>'reason',''),2000);
  v_mode:=case when v_cash#>>'{settings,closureMode}'='daily' then 'daily' else 'service' end;

  -- The archive is preferred; completed-order snapshots are a fallback for
  -- older tables closed before the independent archive was introduced.
  with raw_transactions as (
    select tx.value as transaction,1 as source_priority,
      coalesce(tx.value->>'tableName','—') as table_name
    from jsonb_array_elements(case when jsonb_typeof(v_cash->'paymentArchive')='array'
      then v_cash->'paymentArchive' else '[]'::jsonb end) tx
    union all
    select tx.value,2,coalesce(completed.value->>'tableName','—')
    from jsonb_each(case when jsonb_typeof(v_payload->'employeePadSessionsByEmployee')='object'
      then v_payload->'employeePadSessionsByEmployee' else '{}'::jsonb end) owners
    cross join lateral jsonb_array_elements(case when jsonb_typeof(owners.value->'completedOrders')='array'
      then owners.value->'completedOrders' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
    union all
    select tx.value,3,coalesce(completed.value->>'tableName','—')
    from jsonb_array_elements(case when jsonb_typeof(v_payload#>'{employeePadSessions,completedOrders}')='array'
      then v_payload#>'{employeePadSessions,completedOrders}' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
  ), deduplicated as (
    select distinct on (transaction->>'id') transaction,table_name
    from raw_transactions
    where nullif(btrim(transaction->>'id'),'') is not null
    order by transaction->>'id',source_priority
  ), eligible as (
    select transaction,table_name,transaction->>'id' as id,
      transaction->>'method' as method,
      case when coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then
      v_fund_cents:=(v_cash#>>'{currentCycle,fundCents}')::bigint;
    else
      v_fund_cents:=0;
    end if;
  end if;
  if v_fund_cents>100000000000 then
    raise exception 'Cash fund amount is too large' using errcode='22023';
  end if;

  if p_record ? 'denominations' and jsonb_typeof(p_record->'denominations') is distinct from 'object' then
    raise exception 'Invalid cash denominations' using errcode='22023';
  end if;
  v_denominations:=case when jsonb_typeof(p_record->'denominations')='object' then p_record->'denominations' else '{}'::jsonb end;
  for v_denom_key,v_denom_qty in select key,value from jsonb_each_text(v_denominations) loop
    if v_denom_key not in ('50000','20000','10000','5000','2000','1000','500','200','100','50','20','10','5','2','1')
       or v_denom_qty !~ '^(0|[1-9][0-9]{0,5})$' then
      raise exception 'Invalid cash denomination count' using errcode='22023';
    end if;
    v_denom_total:=v_denom_total+v_denom_key::bigint*v_denom_qty::bigint;
  end loop;
  if v_denominations<>'{}'::jsonb and v_denom_total<>v_cash_counted_cents then
    raise exception 'Cash denomination total does not match counted cash' using errcode='22023';
  end if;

  v_reason:=left(coalesce(p_record->>'reason',''),2000);
  v_mode:=case when v_cash#>>'{settings,closureMode}'='daily' then 'daily' else 'service' end;

  -- The archive is preferred; completed-order snapshots are a fallback for
  -- older tables closed before the independent archive was introduced.
  with raw_transactions as (
    select tx.value as transaction,1 as source_priority,
      coalesce(tx.value->>'tableName','—') as table_name
    from jsonb_array_elements(case when jsonb_typeof(v_cash->'paymentArchive')='array'
      then v_cash->'paymentArchive' else '[]'::jsonb end) tx
    union all
    select tx.value,2,coalesce(completed.value->>'tableName','—')
    from jsonb_each(case when jsonb_typeof(v_payload->'employeePadSessionsByEmployee')='object'
      then v_payload->'employeePadSessionsByEmployee' else '{}'::jsonb end) owners
    cross join lateral jsonb_array_elements(case when jsonb_typeof(owners.value->'completedOrders')='array'
      then owners.value->'completedOrders' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
    union all
    select tx.value,3,coalesce(completed.value->>'tableName','—')
    from jsonb_array_elements(case when jsonb_typeof(v_payload#>'{employeePadSessions,completedOrders}')='array'
      then v_payload#>'{employeePadSessions,completedOrders}' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
  ), deduplicated as (
    select distinct on (transaction->>'id') transaction,table_name
    from raw_transactions
    where nullif(btrim(transaction->>'id'),'') is not null
    order by transaction->>'id',source_priority
  ), eligible as (
    select transaction,table_name,transaction->>'id' as id,
      transaction->>'method' as method,
      case when coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and pg_input_is_valid(transaction->>'createdAt','timestamptz')
      and (transaction->>'createdAt')::timestamptz >= v_started_at::timestamptz
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then
      v_fund_cents:=(v_cash#>>'{currentCycle,fundCents}')::bigint;
    else
      v_fund_cents:=0;
    end if;
  end if;
  if v_fund_cents>100000000000 then
    raise exception 'Cash fund amount is too large' using errcode='22023';
  end if;

  if p_record ? 'denominations' and jsonb_typeof(p_record->'denominations') is distinct from 'object' then
    raise exception 'Invalid cash denominations' using errcode='22023';
  end if;
  v_denominations:=case when jsonb_typeof(p_record->'denominations')='object' then p_record->'denominations' else '{}'::jsonb end;
  for v_denom_key,v_denom_qty in select key,value from jsonb_each_text(v_denominations) loop
    if v_denom_key not in ('50000','20000','10000','5000','2000','1000','500','200','100','50','20','10','5','2','1')
       or v_denom_qty !~ '^(0|[1-9][0-9]{0,5})$' then
      raise exception 'Invalid cash denomination count' using errcode='22023';
    end if;
    v_denom_total:=v_denom_total+v_denom_key::bigint*v_denom_qty::bigint;
  end loop;
  if v_denominations<>'{}'::jsonb and v_denom_total<>v_cash_counted_cents then
    raise exception 'Cash denomination total does not match counted cash' using errcode='22023';
  end if;

  v_reason:=left(coalesce(p_record->>'reason',''),2000);
  v_mode:=case when v_cash#>>'{settings,closureMode}'='daily' then 'daily' else 'service' end;

  -- The archive is preferred; completed-order snapshots are a fallback for
  -- older tables closed before the independent archive was introduced.
  with raw_transactions as (
    select tx.value as transaction,1 as source_priority,
      coalesce(tx.value->>'tableName','—') as table_name
    from jsonb_array_elements(case when jsonb_typeof(v_cash->'paymentArchive')='array'
      then v_cash->'paymentArchive' else '[]'::jsonb end) tx
    union all
    select tx.value,2,coalesce(completed.value->>'tableName','—')
    from jsonb_each(case when jsonb_typeof(v_payload->'employeePadSessionsByEmployee')='object'
      then v_payload->'employeePadSessionsByEmployee' else '{}'::jsonb end) owners
    cross join lateral jsonb_array_elements(case when jsonb_typeof(owners.value->'completedOrders')='array'
      then owners.value->'completedOrders' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
    union all
    select tx.value,3,coalesce(completed.value->>'tableName','—')
    from jsonb_array_elements(case when jsonb_typeof(v_payload#>'{employeePadSessions,completedOrders}')='array'
      then v_payload#>'{employeePadSessions,completedOrders}' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
  ), deduplicated as (
    select distinct on (transaction->>'id') transaction,table_name
    from raw_transactions
    where nullif(btrim(transaction->>'id'),'') is not null
    order by transaction->>'id',source_priority
  ), eligible as (
    select transaction,table_name,transaction->>'id' as id,
      transaction->>'method' as method,
      case when coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;

        then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and pg_input_is_valid(transaction->>'createdAt','timestamptz')
      and (transaction->>'createdAt')::timestamptz >= v_started_at::timestamptz
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then
      v_fund_cents:=(v_cash#>>'{currentCycle,fundCents}')::bigint;
    else
      v_fund_cents:=0;
    end if;
  end if;
  if v_fund_cents>100000000000 then
    raise exception 'Cash fund amount is too large' using errcode='22023';
  end if;

  if p_record ? 'denominations' and jsonb_typeof(p_record->'denominations') is distinct from 'object' then
    raise exception 'Invalid cash denominations' using errcode='22023';
  end if;
  v_denominations:=case when jsonb_typeof(p_record->'denominations')='object' then p_record->'denominations' else '{}'::jsonb end;
  for v_denom_key,v_denom_qty in select key,value from jsonb_each_text(v_denominations) loop
    if v_denom_key not in ('50000','20000','10000','5000','2000','1000','500','200','100','50','20','10','5','2','1')
       or v_denom_qty !~ '^(0|[1-9][0-9]{0,5})$' then
      raise exception 'Invalid cash denomination count' using errcode='22023';
    end if;
    v_denom_total:=v_denom_total+v_denom_key::bigint*v_denom_qty::bigint;
  end loop;
  if v_denominations<>'{}'::jsonb and v_denom_total<>v_cash_counted_cents then
    raise exception 'Cash denomination total does not match counted cash' using errcode='22023';
  end if;

  v_reason:=left(coalesce(p_record->>'reason',''),2000);
  v_mode:=case when v_cash#>>'{settings,closureMode}'='daily' then 'daily' else 'service' end;

  -- The archive is preferred; completed-order snapshots are a fallback for
  -- older tables closed before the independent archive was introduced.
  with raw_transactions as (
    select tx.value as transaction,1 as source_priority,
      coalesce(tx.value->>'tableName','—') as table_name
    from jsonb_array_elements(case when jsonb_typeof(v_cash->'paymentArchive')='array'
      then v_cash->'paymentArchive' else '[]'::jsonb end) tx
    union all
    select tx.value,2,coalesce(completed.value->>'tableName','—')
    from jsonb_each(case when jsonb_typeof(v_payload->'employeePadSessionsByEmployee')='object'
      then v_payload->'employeePadSessionsByEmployee' else '{}'::jsonb end) owners
    cross join lateral jsonb_array_elements(case when jsonb_typeof(owners.value->'completedOrders')='array'
      then owners.value->'completedOrders' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
    union all
    select tx.value,3,coalesce(completed.value->>'tableName','—')
    from jsonb_array_elements(case when jsonb_typeof(v_payload#>'{employeePadSessions,completedOrders}')='array'
      then v_payload#>'{employeePadSessions,completedOrders}' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
  ), deduplicated as (
    select distinct on (transaction->>'id') transaction,table_name
    from raw_transactions
    where nullif(btrim(transaction->>'id'),'') is not null
    order by transaction->>'id',source_priority
  ), eligible as (
    select transaction,table_name,transaction->>'id' as id,
      transaction->>'method' as method,
      case when coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then
      v_fund_cents:=(v_cash#>>'{currentCycle,fundCents}')::bigint;
    else
      v_fund_cents:=0;
    end if;
  end if;
  if v_fund_cents>100000000000 then
    raise exception 'Cash fund amount is too large' using errcode='22023';
  end if;

  if p_record ? 'denominations' and jsonb_typeof(p_record->'denominations') is distinct from 'object' then
    raise exception 'Invalid cash denominations' using errcode='22023';
  end if;
  v_denominations:=case when jsonb_typeof(p_record->'denominations')='object' then p_record->'denominations' else '{}'::jsonb end;
  for v_denom_key,v_denom_qty in select key,value from jsonb_each_text(v_denominations) loop
    if v_denom_key not in ('50000','20000','10000','5000','2000','1000','500','200','100','50','20','10','5','2','1')
       or v_denom_qty !~ '^(0|[1-9][0-9]{0,5})$' then
      raise exception 'Invalid cash denomination count' using errcode='22023';
    end if;
    v_denom_total:=v_denom_total+v_denom_key::bigint*v_denom_qty::bigint;
  end loop;
  if v_denominations<>'{}'::jsonb and v_denom_total<>v_cash_counted_cents then
    raise exception 'Cash denomination total does not match counted cash' using errcode='22023';
  end if;

  v_reason:=left(coalesce(p_record->>'reason',''),2000);
  v_mode:=case when v_cash#>>'{settings,closureMode}'='daily' then 'daily' else 'service' end;

  -- The archive is preferred; completed-order snapshots are a fallback for
  -- older tables closed before the independent archive was introduced.
  with raw_transactions as (
    select tx.value as transaction,1 as source_priority,
      coalesce(tx.value->>'tableName','—') as table_name
    from jsonb_array_elements(case when jsonb_typeof(v_cash->'paymentArchive')='array'
      then v_cash->'paymentArchive' else '[]'::jsonb end) tx
    union all
    select tx.value,2,coalesce(completed.value->>'tableName','—')
    from jsonb_each(case when jsonb_typeof(v_payload->'employeePadSessionsByEmployee')='object'
      then v_payload->'employeePadSessionsByEmployee' else '{}'::jsonb end) owners
    cross join lateral jsonb_array_elements(case when jsonb_typeof(owners.value->'completedOrders')='array'
      then owners.value->'completedOrders' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
    union all
    select tx.value,3,coalesce(completed.value->>'tableName','—')
    from jsonb_array_elements(case when jsonb_typeof(v_payload#>'{employeePadSessions,completedOrders}')='array'
      then v_payload#>'{employeePadSessions,completedOrders}' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
  ), deduplicated as (
    select distinct on (transaction->>'id') transaction,table_name
    from raw_transactions
    where nullif(btrim(transaction->>'id'),'') is not null
    order by transaction->>'id',source_priority
  ), eligible as (
    select transaction,table_name,transaction->>'id' as id,
      transaction->>'method' as method,
      case when coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and pg_input_is_valid(transaction->>'createdAt','timestamptz')
      and (transaction->>'createdAt')::timestamptz >= v_started_at::timestamptz
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then
      v_fund_cents:=(v_cash#>>'{currentCycle,fundCents}')::bigint;
    else
      v_fund_cents:=0;
    end if;
  end if;
  if v_fund_cents>100000000000 then
    raise exception 'Cash fund amount is too large' using errcode='22023';
  end if;

  if p_record ? 'denominations' and jsonb_typeof(p_record->'denominations') is distinct from 'object' then
    raise exception 'Invalid cash denominations' using errcode='22023';
  end if;
  v_denominations:=case when jsonb_typeof(p_record->'denominations')='object' then p_record->'denominations' else '{}'::jsonb end;
  for v_denom_key,v_denom_qty in select key,value from jsonb_each_text(v_denominations) loop
    if v_denom_key not in ('50000','20000','10000','5000','2000','1000','500','200','100','50','20','10','5','2','1')
       or v_denom_qty !~ '^(0|[1-9][0-9]{0,5})$' then
      raise exception 'Invalid cash denomination count' using errcode='22023';
    end if;
    v_denom_total:=v_denom_total+v_denom_key::bigint*v_denom_qty::bigint;
  end loop;
  if v_denominations<>'{}'::jsonb and v_denom_total<>v_cash_counted_cents then
    raise exception 'Cash denomination total does not match counted cash' using errcode='22023';
  end if;

  v_reason:=left(coalesce(p_record->>'reason',''),2000);
  v_mode:=case when v_cash#>>'{settings,closureMode}'='daily' then 'daily' else 'service' end;

  -- The archive is preferred; completed-order snapshots are a fallback for
  -- older tables closed before the independent archive was introduced.
  with raw_transactions as (
    select tx.value as transaction,1 as source_priority,
      coalesce(tx.value->>'tableName','—') as table_name
    from jsonb_array_elements(case when jsonb_typeof(v_cash->'paymentArchive')='array'
      then v_cash->'paymentArchive' else '[]'::jsonb end) tx
    union all
    select tx.value,2,coalesce(completed.value->>'tableName','—')
    from jsonb_each(case when jsonb_typeof(v_payload->'employeePadSessionsByEmployee')='object'
      then v_payload->'employeePadSessionsByEmployee' else '{}'::jsonb end) owners
    cross join lateral jsonb_array_elements(case when jsonb_typeof(owners.value->'completedOrders')='array'
      then owners.value->'completedOrders' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
    union all
    select tx.value,3,coalesce(completed.value->>'tableName','—')
    from jsonb_array_elements(case when jsonb_typeof(v_payload#>'{employeePadSessions,completedOrders}')='array'
      then v_payload#>'{employeePadSessions,completedOrders}' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
  ), deduplicated as (
    select distinct on (transaction->>'id') transaction,table_name
    from raw_transactions
    where nullif(btrim(transaction->>'id'),'') is not null
    order by transaction->>'id',source_priority
  ), eligible as (
    select transaction,table_name,transaction->>'id' as id,
      transaction->>'method' as method,
      case when coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;

        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and pg_input_is_valid(transaction->>'createdAt','timestamptz')
      and (transaction->>'createdAt')::timestamptz >= v_started_at::timestamptz
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then
      v_fund_cents:=(v_cash#>>'{currentCycle,fundCents}')::bigint;
    else
      v_fund_cents:=0;
    end if;
  end if;
  if v_fund_cents>100000000000 then
    raise exception 'Cash fund amount is too large' using errcode='22023';
  end if;

  if p_record ? 'denominations' and jsonb_typeof(p_record->'denominations') is distinct from 'object' then
    raise exception 'Invalid cash denominations' using errcode='22023';
  end if;
  v_denominations:=case when jsonb_typeof(p_record->'denominations')='object' then p_record->'denominations' else '{}'::jsonb end;
  for v_denom_key,v_denom_qty in select key,value from jsonb_each_text(v_denominations) loop
    if v_denom_key not in ('50000','20000','10000','5000','2000','1000','500','200','100','50','20','10','5','2','1')
       or v_denom_qty !~ '^(0|[1-9][0-9]{0,5})$' then
      raise exception 'Invalid cash denomination count' using errcode='22023';
    end if;
    v_denom_total:=v_denom_total+v_denom_key::bigint*v_denom_qty::bigint;
  end loop;
  if v_denominations<>'{}'::jsonb and v_denom_total<>v_cash_counted_cents then
    raise exception 'Cash denomination total does not match counted cash' using errcode='22023';
  end if;

  v_reason:=left(coalesce(p_record->>'reason',''),2000);
  v_mode:=case when v_cash#>>'{settings,closureMode}'='daily' then 'daily' else 'service' end;

  -- The archive is preferred; completed-order snapshots are a fallback for
  -- older tables closed before the independent archive was introduced.
  with raw_transactions as (
    select tx.value as transaction,1 as source_priority,
      coalesce(tx.value->>'tableName','—') as table_name
    from jsonb_array_elements(case when jsonb_typeof(v_cash->'paymentArchive')='array'
      then v_cash->'paymentArchive' else '[]'::jsonb end) tx
    union all
    select tx.value,2,coalesce(completed.value->>'tableName','—')
    from jsonb_each(case when jsonb_typeof(v_payload->'employeePadSessionsByEmployee')='object'
      then v_payload->'employeePadSessionsByEmployee' else '{}'::jsonb end) owners
    cross join lateral jsonb_array_elements(case when jsonb_typeof(owners.value->'completedOrders')='array'
      then owners.value->'completedOrders' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
    union all
    select tx.value,3,coalesce(completed.value->>'tableName','—')
    from jsonb_array_elements(case when jsonb_typeof(v_payload#>'{employeePadSessions,completedOrders}')='array'
      then v_payload#>'{employeePadSessions,completedOrders}' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
  ), deduplicated as (
    select distinct on (transaction->>'id') transaction,table_name
    from raw_transactions
    where nullif(btrim(transaction->>'id'),'') is not null
    order by transaction->>'id',source_priority
  ), eligible as (
    select transaction,table_name,transaction->>'id' as id,
      transaction->>'method' as method,
      case when coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then
      v_fund_cents:=(v_cash#>>'{currentCycle,fundCents}')::bigint;
    else
      v_fund_cents:=0;
    end if;
  end if;
  if v_fund_cents>100000000000 then
    raise exception 'Cash fund amount is too large' using errcode='22023';
  end if;

  if p_record ? 'denominations' and jsonb_typeof(p_record->'denominations') is distinct from 'object' then
    raise exception 'Invalid cash denominations' using errcode='22023';
  end if;
  v_denominations:=case when jsonb_typeof(p_record->'denominations')='object' then p_record->'denominations' else '{}'::jsonb end;
  for v_denom_key,v_denom_qty in select key,value from jsonb_each_text(v_denominations) loop
    if v_denom_key not in ('50000','20000','10000','5000','2000','1000','500','200','100','50','20','10','5','2','1')
       or v_denom_qty !~ '^(0|[1-9][0-9]{0,5})$' then
      raise exception 'Invalid cash denomination count' using errcode='22023';
    end if;
    v_denom_total:=v_denom_total+v_denom_key::bigint*v_denom_qty::bigint;
  end loop;
  if v_denominations<>'{}'::jsonb and v_denom_total<>v_cash_counted_cents then
    raise exception 'Cash denomination total does not match counted cash' using errcode='22023';
  end if;

  v_reason:=left(coalesce(p_record->>'reason',''),2000);
  v_mode:=case when v_cash#>>'{settings,closureMode}'='daily' then 'daily' else 'service' end;

  -- The archive is preferred; completed-order snapshots are a fallback for
  -- older tables closed before the independent archive was introduced.
  with raw_transactions as (
    select tx.value as transaction,1 as source_priority,
      coalesce(tx.value->>'tableName','—') as table_name
    from jsonb_array_elements(case when jsonb_typeof(v_cash->'paymentArchive')='array'
      then v_cash->'paymentArchive' else '[]'::jsonb end) tx
    union all
    select tx.value,2,coalesce(completed.value->>'tableName','—')
    from jsonb_each(case when jsonb_typeof(v_payload->'employeePadSessionsByEmployee')='object'
      then v_payload->'employeePadSessionsByEmployee' else '{}'::jsonb end) owners
    cross join lateral jsonb_array_elements(case when jsonb_typeof(owners.value->'completedOrders')='array'
      then owners.value->'completedOrders' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
    union all
    select tx.value,3,coalesce(completed.value->>'tableName','—')
    from jsonb_array_elements(case when jsonb_typeof(v_payload#>'{employeePadSessions,completedOrders}')='array'
      then v_payload#>'{employeePadSessions,completedOrders}' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
  ), deduplicated as (
    select distinct on (transaction->>'id') transaction,table_name
    from raw_transactions
    where nullif(btrim(transaction->>'id'),'') is not null
    order by transaction->>'id',source_priority
  ), eligible as (
    select transaction,table_name,transaction->>'id' as id,
      transaction->>'method' as method,
      case when coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and pg_input_is_valid(transaction->>'createdAt','timestamptz')
      and (transaction->>'createdAt')::timestamptz >= v_started_at::timestamptz
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then
      v_fund_cents:=(v_cash#>>'{currentCycle,fundCents}')::bigint;
    else
      v_fund_cents:=0;
    end if;
  end if;
  if v_fund_cents>100000000000 then
    raise exception 'Cash fund amount is too large' using errcode='22023';
  end if;

  if p_record ? 'denominations' and jsonb_typeof(p_record->'denominations') is distinct from 'object' then
    raise exception 'Invalid cash denominations' using errcode='22023';
  end if;
  v_denominations:=case when jsonb_typeof(p_record->'denominations')='object' then p_record->'denominations' else '{}'::jsonb end;
  for v_denom_key,v_denom_qty in select key,value from jsonb_each_text(v_denominations) loop
    if v_denom_key not in ('50000','20000','10000','5000','2000','1000','500','200','100','50','20','10','5','2','1')
       or v_denom_qty !~ '^(0|[1-9][0-9]{0,5})$' then
      raise exception 'Invalid cash denomination count' using errcode='22023';
    end if;
    v_denom_total:=v_denom_total+v_denom_key::bigint*v_denom_qty::bigint;
  end loop;
  if v_denominations<>'{}'::jsonb and v_denom_total<>v_cash_counted_cents then
    raise exception 'Cash denomination total does not match counted cash' using errcode='22023';
  end if;

  v_reason:=left(coalesce(p_record->>'reason',''),2000);
  v_mode:=case when v_cash#>>'{settings,closureMode}'='daily' then 'daily' else 'service' end;

  -- The archive is preferred; completed-order snapshots are a fallback for
  -- older tables closed before the independent archive was introduced.
  with raw_transactions as (
    select tx.value as transaction,1 as source_priority,
      coalesce(tx.value->>'tableName','—') as table_name
    from jsonb_array_elements(case when jsonb_typeof(v_cash->'paymentArchive')='array'
      then v_cash->'paymentArchive' else '[]'::jsonb end) tx
    union all
    select tx.value,2,coalesce(completed.value->>'tableName','—')
    from jsonb_each(case when jsonb_typeof(v_payload->'employeePadSessionsByEmployee')='object'
      then v_payload->'employeePadSessionsByEmployee' else '{}'::jsonb end) owners
    cross join lateral jsonb_array_elements(case when jsonb_typeof(owners.value->'completedOrders')='array'
      then owners.value->'completedOrders' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
    union all
    select tx.value,3,coalesce(completed.value->>'tableName','—')
    from jsonb_array_elements(case when jsonb_typeof(v_payload#>'{employeePadSessions,completedOrders}')='array'
      then v_payload#>'{employeePadSessions,completedOrders}' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
  ), deduplicated as (
    select distinct on (transaction->>'id') transaction,table_name
    from raw_transactions
    where nullif(btrim(transaction->>'id'),'') is not null
    order by transaction->>'id',source_priority
  ), eligible as (
    select transaction,table_name,transaction->>'id' as id,
      transaction->>'method' as method,
      case when coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then
      v_fund_cents:=(v_cash#>>'{currentCycle,fundCents}')::bigint;
    else
      v_fund_cents:=0;
    end if;
  end if;
  if v_fund_cents>100000000000 then
    raise exception 'Cash fund amount is too large' using errcode='22023';
  end if;

  if p_record ? 'denominations' and jsonb_typeof(p_record->'denominations') is distinct from 'object' then
    raise exception 'Invalid cash denominations' using errcode='22023';
  end if;
  v_denominations:=case when jsonb_typeof(p_record->'denominations')='object' then p_record->'denominations' else '{}'::jsonb end;
  for v_denom_key,v_denom_qty in select key,value from jsonb_each_text(v_denominations) loop
    if v_denom_key not in ('50000','20000','10000','5000','2000','1000','500','200','100','50','20','10','5','2','1')
       or v_denom_qty !~ '^(0|[1-9][0-9]{0,5})$' then
      raise exception 'Invalid cash denomination count' using errcode='22023';
    end if;
    v_denom_total:=v_denom_total+v_denom_key::bigint*v_denom_qty::bigint;
  end loop;
  if v_denominations<>'{}'::jsonb and v_denom_total<>v_cash_counted_cents then
    raise exception 'Cash denomination total does not match counted cash' using errcode='22023';
  end if;

  v_reason:=left(coalesce(p_record->>'reason',''),2000);
  v_mode:=case when v_cash#>>'{settings,closureMode}'='daily' then 'daily' else 'service' end;

  -- The archive is preferred; completed-order snapshots are a fallback for
  -- older tables closed before the independent archive was introduced.
  with raw_transactions as (
    select tx.value as transaction,1 as source_priority,
      coalesce(tx.value->>'tableName','—') as table_name
    from jsonb_array_elements(case when jsonb_typeof(v_cash->'paymentArchive')='array'
      then v_cash->'paymentArchive' else '[]'::jsonb end) tx
    union all
    select tx.value,2,coalesce(completed.value->>'tableName','—')
    from jsonb_each(case when jsonb_typeof(v_payload->'employeePadSessionsByEmployee')='object'
      then v_payload->'employeePadSessionsByEmployee' else '{}'::jsonb end) owners
    cross join lateral jsonb_array_elements(case when jsonb_typeof(owners.value->'completedOrders')='array'
      then owners.value->'completedOrders' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
    union all
    select tx.value,3,coalesce(completed.value->>'tableName','—')
    from jsonb_array_elements(case when jsonb_typeof(v_payload#>'{employeePadSessions,completedOrders}')='array'
      then v_payload#>'{employeePadSessions,completedOrders}' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
  ), deduplicated as (
    select distinct on (transaction->>'id') transaction,table_name
    from raw_transactions
    where nullif(btrim(transaction->>'id'),'') is not null
    order by transaction->>'id',source_priority
  ), eligible as (
    select transaction,table_name,transaction->>'id' as id,
      transaction->>'method' as method,
      case when coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and pg_input_is_valid(transaction->>'createdAt','timestamptz')
      and (transaction->>'createdAt')::timestamptz >= v_started_at::timestamptz
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then
      v_fund_cents:=(v_cash#>>'{currentCycle,fundCents}')::bigint;
    else
      v_fund_cents:=0;
    end if;
  end if;
  if v_fund_cents>100000000000 then
    raise exception 'Cash fund amount is too large' using errcode='22023';
  end if;

  if p_record ? 'denominations' and jsonb_typeof(p_record->'denominations') is distinct from 'object' then
    raise exception 'Invalid cash denominations' using errcode='22023';
  end if;
  v_denominations:=case when jsonb_typeof(p_record->'denominations')='object' then p_record->'denominations' else '{}'::jsonb end;
  for v_denom_key,v_denom_qty in select key,value from jsonb_each_text(v_denominations) loop
    if v_denom_key not in ('50000','20000','10000','5000','2000','1000','500','200','100','50','20','10','5','2','1')
       or v_denom_qty !~ '^(0|[1-9][0-9]{0,5})$' then
      raise exception 'Invalid cash denomination count' using errcode='22023';
    end if;
    v_denom_total:=v_denom_total+v_denom_key::bigint*v_denom_qty::bigint;
  end loop;
  if v_denominations<>'{}'::jsonb and v_denom_total<>v_cash_counted_cents then
    raise exception 'Cash denomination total does not match counted cash' using errcode='22023';
  end if;

  v_reason:=left(coalesce(p_record->>'reason',''),2000);
  v_mode:=case when v_cash#>>'{settings,closureMode}'='daily' then 'daily' else 'service' end;

  -- The archive is preferred; completed-order snapshots are a fallback for
  -- older tables closed before the independent archive was introduced.
  with raw_transactions as (
    select tx.value as transaction,1 as source_priority,
      coalesce(tx.value->>'tableName','—') as table_name
    from jsonb_array_elements(case when jsonb_typeof(v_cash->'paymentArchive')='array'
      then v_cash->'paymentArchive' else '[]'::jsonb end) tx
    union all
    select tx.value,2,coalesce(completed.value->>'tableName','—')
    from jsonb_each(case when jsonb_typeof(v_payload->'employeePadSessionsByEmployee')='object'
      then v_payload->'employeePadSessionsByEmployee' else '{}'::jsonb end) owners
    cross join lateral jsonb_array_elements(case when jsonb_typeof(owners.value->'completedOrders')='array'
      then owners.value->'completedOrders' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
    union all
    select tx.value,3,coalesce(completed.value->>'tableName','—')
    from jsonb_array_elements(case when jsonb_typeof(v_payload#>'{employeePadSessions,completedOrders}')='array'
      then v_payload#>'{employeePadSessions,completedOrders}' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
  ), deduplicated as (
    select distinct on (transaction->>'id') transaction,table_name
    from raw_transactions
    where nullif(btrim(transaction->>'id'),'') is not null
    order by transaction->>'id',source_priority
  ), eligible as (
    select transaction,table_name,transaction->>'id' as id,
      transaction->>'method' as method,
      case when coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then
      v_fund_cents:=(v_cash#>>'{currentCycle,fundCents}')::bigint;
    else
      v_fund_cents:=0;
    end if;
  end if;
  if v_fund_cents>100000000000 then
    raise exception 'Cash fund amount is too large' using errcode='22023';
  end if;

  if p_record ? 'denominations' and jsonb_typeof(p_record->'denominations') is distinct from 'object' then
    raise exception 'Invalid cash denominations' using errcode='22023';
  end if;
  v_denominations:=case when jsonb_typeof(p_record->'denominations')='object' then p_record->'denominations' else '{}'::jsonb end;
  for v_denom_key,v_denom_qty in select key,value from jsonb_each_text(v_denominations) loop
    if v_denom_key not in ('50000','20000','10000','5000','2000','1000','500','200','100','50','20','10','5','2','1')
       or v_denom_qty !~ '^(0|[1-9][0-9]{0,5})$' then
      raise exception 'Invalid cash denomination count' using errcode='22023';
    end if;
    v_denom_total:=v_denom_total+v_denom_key::bigint*v_denom_qty::bigint;
  end loop;
  if v_denominations<>'{}'::jsonb and v_denom_total<>v_cash_counted_cents then
    raise exception 'Cash denomination total does not match counted cash' using errcode='22023';
  end if;

  v_reason:=left(coalesce(p_record->>'reason',''),2000);
  v_mode:=case when v_cash#>>'{settings,closureMode}'='daily' then 'daily' else 'service' end;

  -- The archive is preferred; completed-order snapshots are a fallback for
  -- older tables closed before the independent archive was introduced.
  with raw_transactions as (
    select tx.value as transaction,1 as source_priority,
      coalesce(tx.value->>'tableName','—') as table_name
    from jsonb_array_elements(case when jsonb_typeof(v_cash->'paymentArchive')='array'
      then v_cash->'paymentArchive' else '[]'::jsonb end) tx
    union all
    select tx.value,2,coalesce(completed.value->>'tableName','—')
    from jsonb_each(case when jsonb_typeof(v_payload->'employeePadSessionsByEmployee')='object'
      then v_payload->'employeePadSessionsByEmployee' else '{}'::jsonb end) owners
    cross join lateral jsonb_array_elements(case when jsonb_typeof(owners.value->'completedOrders')='array'
      then owners.value->'completedOrders' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
    union all
    select tx.value,3,coalesce(completed.value->>'tableName','—')
    from jsonb_array_elements(case when jsonb_typeof(v_payload#>'{employeePadSessions,completedOrders}')='array'
      then v_payload#>'{employeePadSessions,completedOrders}' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
  ), deduplicated as (
    select distinct on (transaction->>'id') transaction,table_name
    from raw_transactions
    where nullif(btrim(transaction->>'id'),'') is not null
    order by transaction->>'id',source_priority
  ), eligible as (
    select transaction,table_name,transaction->>'id' as id,
      transaction->>'method' as method,
      case when coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and pg_input_is_valid(transaction->>'createdAt','timestamptz')
      and (transaction->>'createdAt')::timestamptz >= v_started_at::timestamptz
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then
      v_fund_cents:=(v_cash#>>'{currentCycle,fundCents}')::bigint;
    else
      v_fund_cents:=0;
    end if;
  end if;
  if v_fund_cents>100000000000 then
    raise exception 'Cash fund amount is too large' using errcode='22023';
  end if;

  if p_record ? 'denominations' and jsonb_typeof(p_record->'denominations') is distinct from 'object' then
    raise exception 'Invalid cash denominations' using errcode='22023';
  end if;
  v_denominations:=case when jsonb_typeof(p_record->'denominations')='object' then p_record->'denominations' else '{}'::jsonb end;
  for v_denom_key,v_denom_qty in select key,value from jsonb_each_text(v_denominations) loop
    if v_denom_key not in ('50000','20000','10000','5000','2000','1000','500','200','100','50','20','10','5','2','1')
       or v_denom_qty !~ '^(0|[1-9][0-9]{0,5})$' then
      raise exception 'Invalid cash denomination count' using errcode='22023';
    end if;
    v_denom_total:=v_denom_total+v_denom_key::bigint*v_denom_qty::bigint;
  end loop;
  if v_denominations<>'{}'::jsonb and v_denom_total<>v_cash_counted_cents then
    raise exception 'Cash denomination total does not match counted cash' using errcode='22023';
  end if;

  v_reason:=left(coalesce(p_record->>'reason',''),2000);
  v_mode:=case when v_cash#>>'{settings,closureMode}'='daily' then 'daily' else 'service' end;

  -- The archive is preferred; completed-order snapshots are a fallback for
  -- older tables closed before the independent archive was introduced.
  with raw_transactions as (
    select tx.value as transaction,1 as source_priority,
      coalesce(tx.value->>'tableName','—') as table_name
    from jsonb_array_elements(case when jsonb_typeof(v_cash->'paymentArchive')='array'
      then v_cash->'paymentArchive' else '[]'::jsonb end) tx
    union all
    select tx.value,2,coalesce(completed.value->>'tableName','—')
    from jsonb_each(case when jsonb_typeof(v_payload->'employeePadSessionsByEmployee')='object'
      then v_payload->'employeePadSessionsByEmployee' else '{}'::jsonb end) owners
    cross join lateral jsonb_array_elements(case when jsonb_typeof(owners.value->'completedOrders')='array'
      then owners.value->'completedOrders' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
    union all
    select tx.value,3,coalesce(completed.value->>'tableName','—')
    from jsonb_array_elements(case when jsonb_typeof(v_payload#>'{employeePadSessions,completedOrders}')='array'
      then v_payload#>'{employeePadSessions,completedOrders}' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
  ), deduplicated as (
    select distinct on (transaction->>'id') transaction,table_name
    from raw_transactions
    where nullif(btrim(transaction->>'id'),'') is not null
    order by transaction->>'id',source_priority
  ), eligible as (
    select transaction,table_name,transaction->>'id' as id,
      transaction->>'method' as method,
      case when coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;

        then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and pg_input_is_valid(transaction->>'createdAt','timestamptz')
      and (transaction->>'createdAt')::timestamptz >= v_started_at::timestamptz
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then
      v_fund_cents:=(v_cash#>>'{currentCycle,fundCents}')::bigint;
    else
      v_fund_cents:=0;
    end if;
  end if;
  if v_fund_cents>100000000000 then
    raise exception 'Cash fund amount is too large' using errcode='22023';
  end if;

  if p_record ? 'denominations' and jsonb_typeof(p_record->'denominations') is distinct from 'object' then
    raise exception 'Invalid cash denominations' using errcode='22023';
  end if;
  v_denominations:=case when jsonb_typeof(p_record->'denominations')='object' then p_record->'denominations' else '{}'::jsonb end;
  for v_denom_key,v_denom_qty in select key,value from jsonb_each_text(v_denominations) loop
    if v_denom_key not in ('50000','20000','10000','5000','2000','1000','500','200','100','50','20','10','5','2','1')
       or v_denom_qty !~ '^(0|[1-9][0-9]{0,5})$' then
      raise exception 'Invalid cash denomination count' using errcode='22023';
    end if;
    v_denom_total:=v_denom_total+v_denom_key::bigint*v_denom_qty::bigint;
  end loop;
  if v_denominations<>'{}'::jsonb and v_denom_total<>v_cash_counted_cents then
    raise exception 'Cash denomination total does not match counted cash' using errcode='22023';
  end if;

  v_reason:=left(coalesce(p_record->>'reason',''),2000);
  v_mode:=case when v_cash#>>'{settings,closureMode}'='daily' then 'daily' else 'service' end;

  -- The archive is preferred; completed-order snapshots are a fallback for
  -- older tables closed before the independent archive was introduced.
  with raw_transactions as (
    select tx.value as transaction,1 as source_priority,
      coalesce(tx.value->>'tableName','—') as table_name
    from jsonb_array_elements(case when jsonb_typeof(v_cash->'paymentArchive')='array'
      then v_cash->'paymentArchive' else '[]'::jsonb end) tx
    union all
    select tx.value,2,coalesce(completed.value->>'tableName','—')
    from jsonb_each(case when jsonb_typeof(v_payload->'employeePadSessionsByEmployee')='object'
      then v_payload->'employeePadSessionsByEmployee' else '{}'::jsonb end) owners
    cross join lateral jsonb_array_elements(case when jsonb_typeof(owners.value->'completedOrders')='array'
      then owners.value->'completedOrders' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
    union all
    select tx.value,3,coalesce(completed.value->>'tableName','—')
    from jsonb_array_elements(case when jsonb_typeof(v_payload#>'{employeePadSessions,completedOrders}')='array'
      then v_payload#>'{employeePadSessions,completedOrders}' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
  ), deduplicated as (
    select distinct on (transaction->>'id') transaction,table_name
    from raw_transactions
    where nullif(btrim(transaction->>'id'),'') is not null
    order by transaction->>'id',source_priority
  ), eligible as (
    select transaction,table_name,transaction->>'id' as id,
      transaction->>'method' as method,
      case when coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then
      v_fund_cents:=(v_cash#>>'{currentCycle,fundCents}')::bigint;
    else
      v_fund_cents:=0;
    end if;
  end if;
  if v_fund_cents>100000000000 then
    raise exception 'Cash fund amount is too large' using errcode='22023';
  end if;

  if p_record ? 'denominations' and jsonb_typeof(p_record->'denominations') is distinct from 'object' then
    raise exception 'Invalid cash denominations' using errcode='22023';
  end if;
  v_denominations:=case when jsonb_typeof(p_record->'denominations')='object' then p_record->'denominations' else '{}'::jsonb end;
  for v_denom_key,v_denom_qty in select key,value from jsonb_each_text(v_denominations) loop
    if v_denom_key not in ('50000','20000','10000','5000','2000','1000','500','200','100','50','20','10','5','2','1')
       or v_denom_qty !~ '^(0|[1-9][0-9]{0,5})$' then
      raise exception 'Invalid cash denomination count' using errcode='22023';
    end if;
    v_denom_total:=v_denom_total+v_denom_key::bigint*v_denom_qty::bigint;
  end loop;
  if v_denominations<>'{}'::jsonb and v_denom_total<>v_cash_counted_cents then
    raise exception 'Cash denomination total does not match counted cash' using errcode='22023';
  end if;

  v_reason:=left(coalesce(p_record->>'reason',''),2000);
  v_mode:=case when v_cash#>>'{settings,closureMode}'='daily' then 'daily' else 'service' end;

  -- The archive is preferred; completed-order snapshots are a fallback for
  -- older tables closed before the independent archive was introduced.
  with raw_transactions as (
    select tx.value as transaction,1 as source_priority,
      coalesce(tx.value->>'tableName','—') as table_name
    from jsonb_array_elements(case when jsonb_typeof(v_cash->'paymentArchive')='array'
      then v_cash->'paymentArchive' else '[]'::jsonb end) tx
    union all
    select tx.value,2,coalesce(completed.value->>'tableName','—')
    from jsonb_each(case when jsonb_typeof(v_payload->'employeePadSessionsByEmployee')='object'
      then v_payload->'employeePadSessionsByEmployee' else '{}'::jsonb end) owners
    cross join lateral jsonb_array_elements(case when jsonb_typeof(owners.value->'completedOrders')='array'
      then owners.value->'completedOrders' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
    union all
    select tx.value,3,coalesce(completed.value->>'tableName','—')
    from jsonb_array_elements(case when jsonb_typeof(v_payload#>'{employeePadSessions,completedOrders}')='array'
      then v_payload#>'{employeePadSessions,completedOrders}' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
  ), deduplicated as (
    select distinct on (transaction->>'id') transaction,table_name
    from raw_transactions
    where nullif(btrim(transaction->>'id'),'') is not null
    order by transaction->>'id',source_priority
  ), eligible as (
    select transaction,table_name,transaction->>'id' as id,
      transaction->>'method' as method,
      case when coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and pg_input_is_valid(transaction->>'createdAt','timestamptz')
      and (transaction->>'createdAt')::timestamptz >= v_started_at::timestamptz
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then
      v_fund_cents:=(v_cash#>>'{currentCycle,fundCents}')::bigint;
    else
      v_fund_cents:=0;
    end if;
  end if;
  if v_fund_cents>100000000000 then
    raise exception 'Cash fund amount is too large' using errcode='22023';
  end if;

  if p_record ? 'denominations' and jsonb_typeof(p_record->'denominations') is distinct from 'object' then
    raise exception 'Invalid cash denominations' using errcode='22023';
  end if;
  v_denominations:=case when jsonb_typeof(p_record->'denominations')='object' then p_record->'denominations' else '{}'::jsonb end;
  for v_denom_key,v_denom_qty in select key,value from jsonb_each_text(v_denominations) loop
    if v_denom_key not in ('50000','20000','10000','5000','2000','1000','500','200','100','50','20','10','5','2','1')
       or v_denom_qty !~ '^(0|[1-9][0-9]{0,5})$' then
      raise exception 'Invalid cash denomination count' using errcode='22023';
    end if;
    v_denom_total:=v_denom_total+v_denom_key::bigint*v_denom_qty::bigint;
  end loop;
  if v_denominations<>'{}'::jsonb and v_denom_total<>v_cash_counted_cents then
    raise exception 'Cash denomination total does not match counted cash' using errcode='22023';
  end if;

  v_reason:=left(coalesce(p_record->>'reason',''),2000);
  v_mode:=case when v_cash#>>'{settings,closureMode}'='daily' then 'daily' else 'service' end;

  -- The archive is preferred; completed-order snapshots are a fallback for
  -- older tables closed before the independent archive was introduced.
  with raw_transactions as (
    select tx.value as transaction,1 as source_priority,
      coalesce(tx.value->>'tableName','—') as table_name
    from jsonb_array_elements(case when jsonb_typeof(v_cash->'paymentArchive')='array'
      then v_cash->'paymentArchive' else '[]'::jsonb end) tx
    union all
    select tx.value,2,coalesce(completed.value->>'tableName','—')
    from jsonb_each(case when jsonb_typeof(v_payload->'employeePadSessionsByEmployee')='object'
      then v_payload->'employeePadSessionsByEmployee' else '{}'::jsonb end) owners
    cross join lateral jsonb_array_elements(case when jsonb_typeof(owners.value->'completedOrders')='array'
      then owners.value->'completedOrders' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
    union all
    select tx.value,3,coalesce(completed.value->>'tableName','—')
    from jsonb_array_elements(case when jsonb_typeof(v_payload#>'{employeePadSessions,completedOrders}')='array'
      then v_payload#>'{employeePadSessions,completedOrders}' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
  ), deduplicated as (
    select distinct on (transaction->>'id') transaction,table_name
    from raw_transactions
    where nullif(btrim(transaction->>'id'),'') is not null
    order by transaction->>'id',source_priority
  ), eligible as (
    select transaction,table_name,transaction->>'id' as id,
      transaction->>'method' as method,
      case when coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;

        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and pg_input_is_valid(transaction->>'createdAt','timestamptz')
      and (transaction->>'createdAt')::timestamptz >= v_started_at::timestamptz
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then
      v_fund_cents:=(v_cash#>>'{currentCycle,fundCents}')::bigint;
    else
      v_fund_cents:=0;
    end if;
  end if;
  if v_fund_cents>100000000000 then
    raise exception 'Cash fund amount is too large' using errcode='22023';
  end if;

  if p_record ? 'denominations' and jsonb_typeof(p_record->'denominations') is distinct from 'object' then
    raise exception 'Invalid cash denominations' using errcode='22023';
  end if;
  v_denominations:=case when jsonb_typeof(p_record->'denominations')='object' then p_record->'denominations' else '{}'::jsonb end;
  for v_denom_key,v_denom_qty in select key,value from jsonb_each_text(v_denominations) loop
    if v_denom_key not in ('50000','20000','10000','5000','2000','1000','500','200','100','50','20','10','5','2','1')
       or v_denom_qty !~ '^(0|[1-9][0-9]{0,5})$' then
      raise exception 'Invalid cash denomination count' using errcode='22023';
    end if;
    v_denom_total:=v_denom_total+v_denom_key::bigint*v_denom_qty::bigint;
  end loop;
  if v_denominations<>'{}'::jsonb and v_denom_total<>v_cash_counted_cents then
    raise exception 'Cash denomination total does not match counted cash' using errcode='22023';
  end if;

  v_reason:=left(coalesce(p_record->>'reason',''),2000);
  v_mode:=case when v_cash#>>'{settings,closureMode}'='daily' then 'daily' else 'service' end;

  -- The archive is preferred; completed-order snapshots are a fallback for
  -- older tables closed before the independent archive was introduced.
  with raw_transactions as (
    select tx.value as transaction,1 as source_priority,
      coalesce(tx.value->>'tableName','—') as table_name
    from jsonb_array_elements(case when jsonb_typeof(v_cash->'paymentArchive')='array'
      then v_cash->'paymentArchive' else '[]'::jsonb end) tx
    union all
    select tx.value,2,coalesce(completed.value->>'tableName','—')
    from jsonb_each(case when jsonb_typeof(v_payload->'employeePadSessionsByEmployee')='object'
      then v_payload->'employeePadSessionsByEmployee' else '{}'::jsonb end) owners
    cross join lateral jsonb_array_elements(case when jsonb_typeof(owners.value->'completedOrders')='array'
      then owners.value->'completedOrders' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
    union all
    select tx.value,3,coalesce(completed.value->>'tableName','—')
    from jsonb_array_elements(case when jsonb_typeof(v_payload#>'{employeePadSessions,completedOrders}')='array'
      then v_payload#>'{employeePadSessions,completedOrders}' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
  ), deduplicated as (
    select distinct on (transaction->>'id') transaction,table_name
    from raw_transactions
    where nullif(btrim(transaction->>'id'),'') is not null
    order by transaction->>'id',source_priority
  ), eligible as (
    select transaction,table_name,transaction->>'id' as id,
      transaction->>'method' as method,
      case when coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then
      v_fund_cents:=(v_cash#>>'{currentCycle,fundCents}')::bigint;
    else
      v_fund_cents:=0;
    end if;
  end if;
  if v_fund_cents>100000000000 then
    raise exception 'Cash fund amount is too large' using errcode='22023';
  end if;

  if p_record ? 'denominations' and jsonb_typeof(p_record->'denominations') is distinct from 'object' then
    raise exception 'Invalid cash denominations' using errcode='22023';
  end if;
  v_denominations:=case when jsonb_typeof(p_record->'denominations')='object' then p_record->'denominations' else '{}'::jsonb end;
  for v_denom_key,v_denom_qty in select key,value from jsonb_each_text(v_denominations) loop
    if v_denom_key not in ('50000','20000','10000','5000','2000','1000','500','200','100','50','20','10','5','2','1')
       or v_denom_qty !~ '^(0|[1-9][0-9]{0,5})$' then
      raise exception 'Invalid cash denomination count' using errcode='22023';
    end if;
    v_denom_total:=v_denom_total+v_denom_key::bigint*v_denom_qty::bigint;
  end loop;
  if v_denominations<>'{}'::jsonb and v_denom_total<>v_cash_counted_cents then
    raise exception 'Cash denomination total does not match counted cash' using errcode='22023';
  end if;

  v_reason:=left(coalesce(p_record->>'reason',''),2000);
  v_mode:=case when v_cash#>>'{settings,closureMode}'='daily' then 'daily' else 'service' end;

  -- The archive is preferred; completed-order snapshots are a fallback for
  -- older tables closed before the independent archive was introduced.
  with raw_transactions as (
    select tx.value as transaction,1 as source_priority,
      coalesce(tx.value->>'tableName','—') as table_name
    from jsonb_array_elements(case when jsonb_typeof(v_cash->'paymentArchive')='array'
      then v_cash->'paymentArchive' else '[]'::jsonb end) tx
    union all
    select tx.value,2,coalesce(completed.value->>'tableName','—')
    from jsonb_each(case when jsonb_typeof(v_payload->'employeePadSessionsByEmployee')='object'
      then v_payload->'employeePadSessionsByEmployee' else '{}'::jsonb end) owners
    cross join lateral jsonb_array_elements(case when jsonb_typeof(owners.value->'completedOrders')='array'
      then owners.value->'completedOrders' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
    union all
    select tx.value,3,coalesce(completed.value->>'tableName','—')
    from jsonb_array_elements(case when jsonb_typeof(v_payload#>'{employeePadSessions,completedOrders}')='array'
      then v_payload#>'{employeePadSessions,completedOrders}' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
  ), deduplicated as (
    select distinct on (transaction->>'id') transaction,table_name
    from raw_transactions
    where nullif(btrim(transaction->>'id'),'') is not null
    order by transaction->>'id',source_priority
  ), eligible as (
    select transaction,table_name,transaction->>'id' as id,
      transaction->>'method' as method,
      case when coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and pg_input_is_valid(transaction->>'createdAt','timestamptz')
      and (transaction->>'createdAt')::timestamptz >= v_started_at::timestamptz
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then
      v_fund_cents:=(v_cash#>>'{currentCycle,fundCents}')::bigint;
    else
      v_fund_cents:=0;
    end if;
  end if;
  if v_fund_cents>100000000000 then
    raise exception 'Cash fund amount is too large' using errcode='22023';
  end if;

  if p_record ? 'denominations' and jsonb_typeof(p_record->'denominations') is distinct from 'object' then
    raise exception 'Invalid cash denominations' using errcode='22023';
  end if;
  v_denominations:=case when jsonb_typeof(p_record->'denominations')='object' then p_record->'denominations' else '{}'::jsonb end;
  for v_denom_key,v_denom_qty in select key,value from jsonb_each_text(v_denominations) loop
    if v_denom_key not in ('50000','20000','10000','5000','2000','1000','500','200','100','50','20','10','5','2','1')
       or v_denom_qty !~ '^(0|[1-9][0-9]{0,5})$' then
      raise exception 'Invalid cash denomination count' using errcode='22023';
    end if;
    v_denom_total:=v_denom_total+v_denom_key::bigint*v_denom_qty::bigint;
  end loop;
  if v_denominations<>'{}'::jsonb and v_denom_total<>v_cash_counted_cents then
    raise exception 'Cash denomination total does not match counted cash' using errcode='22023';
  end if;

  v_reason:=left(coalesce(p_record->>'reason',''),2000);
  v_mode:=case when v_cash#>>'{settings,closureMode}'='daily' then 'daily' else 'service' end;

  -- The archive is preferred; completed-order snapshots are a fallback for
  -- older tables closed before the independent archive was introduced.
  with raw_transactions as (
    select tx.value as transaction,1 as source_priority,
      coalesce(tx.value->>'tableName','—') as table_name
    from jsonb_array_elements(case when jsonb_typeof(v_cash->'paymentArchive')='array'
      then v_cash->'paymentArchive' else '[]'::jsonb end) tx
    union all
    select tx.value,2,coalesce(completed.value->>'tableName','—')
    from jsonb_each(case when jsonb_typeof(v_payload->'employeePadSessionsByEmployee')='object'
      then v_payload->'employeePadSessionsByEmployee' else '{}'::jsonb end) owners
    cross join lateral jsonb_array_elements(case when jsonb_typeof(owners.value->'completedOrders')='array'
      then owners.value->'completedOrders' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
    union all
    select tx.value,3,coalesce(completed.value->>'tableName','—')
    from jsonb_array_elements(case when jsonb_typeof(v_payload#>'{employeePadSessions,completedOrders}')='array'
      then v_payload#>'{employeePadSessions,completedOrders}' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
  ), deduplicated as (
    select distinct on (transaction->>'id') transaction,table_name
    from raw_transactions
    where nullif(btrim(transaction->>'id'),'') is not null
    order by transaction->>'id',source_priority
  ), eligible as (
    select transaction,table_name,transaction->>'id' as id,
      transaction->>'method' as method,
      case when coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;

        then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and pg_input_is_valid(transaction->>'createdAt','timestamptz')
      and (transaction->>'createdAt')::timestamptz >= v_started_at::timestamptz
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then
      v_fund_cents:=(v_cash#>>'{currentCycle,fundCents}')::bigint;
    else
      v_fund_cents:=0;
    end if;
  end if;
  if v_fund_cents>100000000000 then
    raise exception 'Cash fund amount is too large' using errcode='22023';
  end if;

  if p_record ? 'denominations' and jsonb_typeof(p_record->'denominations') is distinct from 'object' then
    raise exception 'Invalid cash denominations' using errcode='22023';
  end if;
  v_denominations:=case when jsonb_typeof(p_record->'denominations')='object' then p_record->'denominations' else '{}'::jsonb end;
  for v_denom_key,v_denom_qty in select key,value from jsonb_each_text(v_denominations) loop
    if v_denom_key not in ('50000','20000','10000','5000','2000','1000','500','200','100','50','20','10','5','2','1')
       or v_denom_qty !~ '^(0|[1-9][0-9]{0,5})$' then
      raise exception 'Invalid cash denomination count' using errcode='22023';
    end if;
    v_denom_total:=v_denom_total+v_denom_key::bigint*v_denom_qty::bigint;
  end loop;
  if v_denominations<>'{}'::jsonb and v_denom_total<>v_cash_counted_cents then
    raise exception 'Cash denomination total does not match counted cash' using errcode='22023';
  end if;

  v_reason:=left(coalesce(p_record->>'reason',''),2000);
  v_mode:=case when v_cash#>>'{settings,closureMode}'='daily' then 'daily' else 'service' end;

  -- The archive is preferred; completed-order snapshots are a fallback for
  -- older tables closed before the independent archive was introduced.
  with raw_transactions as (
    select tx.value as transaction,1 as source_priority,
      coalesce(tx.value->>'tableName','—') as table_name
    from jsonb_array_elements(case when jsonb_typeof(v_cash->'paymentArchive')='array'
      then v_cash->'paymentArchive' else '[]'::jsonb end) tx
    union all
    select tx.value,2,coalesce(completed.value->>'tableName','—')
    from jsonb_each(case when jsonb_typeof(v_payload->'employeePadSessionsByEmployee')='object'
      then v_payload->'employeePadSessionsByEmployee' else '{}'::jsonb end) owners
    cross join lateral jsonb_array_elements(case when jsonb_typeof(owners.value->'completedOrders')='array'
      then owners.value->'completedOrders' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
    union all
    select tx.value,3,coalesce(completed.value->>'tableName','—')
    from jsonb_array_elements(case when jsonb_typeof(v_payload#>'{employeePadSessions,completedOrders}')='array'
      then v_payload#>'{employeePadSessions,completedOrders}' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
  ), deduplicated as (
    select distinct on (transaction->>'id') transaction,table_name
    from raw_transactions
    where nullif(btrim(transaction->>'id'),'') is not null
    order by transaction->>'id',source_priority
  ), eligible as (
    select transaction,table_name,transaction->>'id' as id,
      transaction->>'method' as method,
      case when coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then
      v_fund_cents:=(v_cash#>>'{currentCycle,fundCents}')::bigint;
    else
      v_fund_cents:=0;
    end if;
  end if;
  if v_fund_cents>100000000000 then
    raise exception 'Cash fund amount is too large' using errcode='22023';
  end if;

  if p_record ? 'denominations' and jsonb_typeof(p_record->'denominations') is distinct from 'object' then
    raise exception 'Invalid cash denominations' using errcode='22023';
  end if;
  v_denominations:=case when jsonb_typeof(p_record->'denominations')='object' then p_record->'denominations' else '{}'::jsonb end;
  for v_denom_key,v_denom_qty in select key,value from jsonb_each_text(v_denominations) loop
    if v_denom_key not in ('50000','20000','10000','5000','2000','1000','500','200','100','50','20','10','5','2','1')
       or v_denom_qty !~ '^(0|[1-9][0-9]{0,5})$' then
      raise exception 'Invalid cash denomination count' using errcode='22023';
    end if;
    v_denom_total:=v_denom_total+v_denom_key::bigint*v_denom_qty::bigint;
  end loop;
  if v_denominations<>'{}'::jsonb and v_denom_total<>v_cash_counted_cents then
    raise exception 'Cash denomination total does not match counted cash' using errcode='22023';
  end if;

  v_reason:=left(coalesce(p_record->>'reason',''),2000);
  v_mode:=case when v_cash#>>'{settings,closureMode}'='daily' then 'daily' else 'service' end;

  -- The archive is preferred; completed-order snapshots are a fallback for
  -- older tables closed before the independent archive was introduced.
  with raw_transactions as (
    select tx.value as transaction,1 as source_priority,
      coalesce(tx.value->>'tableName','—') as table_name
    from jsonb_array_elements(case when jsonb_typeof(v_cash->'paymentArchive')='array'
      then v_cash->'paymentArchive' else '[]'::jsonb end) tx
    union all
    select tx.value,2,coalesce(completed.value->>'tableName','—')
    from jsonb_each(case when jsonb_typeof(v_payload->'employeePadSessionsByEmployee')='object'
      then v_payload->'employeePadSessionsByEmployee' else '{}'::jsonb end) owners
    cross join lateral jsonb_array_elements(case when jsonb_typeof(owners.value->'completedOrders')='array'
      then owners.value->'completedOrders' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
    union all
    select tx.value,3,coalesce(completed.value->>'tableName','—')
    from jsonb_array_elements(case when jsonb_typeof(v_payload#>'{employeePadSessions,completedOrders}')='array'
      then v_payload#>'{employeePadSessions,completedOrders}' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
  ), deduplicated as (
    select distinct on (transaction->>'id') transaction,table_name
    from raw_transactions
    where nullif(btrim(transaction->>'id'),'') is not null
    order by transaction->>'id',source_priority
  ), eligible as (
    select transaction,table_name,transaction->>'id' as id,
      transaction->>'method' as method,
      case when coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and pg_input_is_valid(transaction->>'createdAt','timestamptz')
      and (transaction->>'createdAt')::timestamptz >= v_started_at::timestamptz
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then
      v_fund_cents:=(v_cash#>>'{currentCycle,fundCents}')::bigint;
    else
      v_fund_cents:=0;
    end if;
  end if;
  if v_fund_cents>100000000000 then
    raise exception 'Cash fund amount is too large' using errcode='22023';
  end if;

  if p_record ? 'denominations' and jsonb_typeof(p_record->'denominations') is distinct from 'object' then
    raise exception 'Invalid cash denominations' using errcode='22023';
  end if;
  v_denominations:=case when jsonb_typeof(p_record->'denominations')='object' then p_record->'denominations' else '{}'::jsonb end;
  for v_denom_key,v_denom_qty in select key,value from jsonb_each_text(v_denominations) loop
    if v_denom_key not in ('50000','20000','10000','5000','2000','1000','500','200','100','50','20','10','5','2','1')
       or v_denom_qty !~ '^(0|[1-9][0-9]{0,5})$' then
      raise exception 'Invalid cash denomination count' using errcode='22023';
    end if;
    v_denom_total:=v_denom_total+v_denom_key::bigint*v_denom_qty::bigint;
  end loop;
  if v_denominations<>'{}'::jsonb and v_denom_total<>v_cash_counted_cents then
    raise exception 'Cash denomination total does not match counted cash' using errcode='22023';
  end if;

  v_reason:=left(coalesce(p_record->>'reason',''),2000);
  v_mode:=case when v_cash#>>'{settings,closureMode}'='daily' then 'daily' else 'service' end;

  -- The archive is preferred; completed-order snapshots are a fallback for
  -- older tables closed before the independent archive was introduced.
  with raw_transactions as (
    select tx.value as transaction,1 as source_priority,
      coalesce(tx.value->>'tableName','—') as table_name
    from jsonb_array_elements(case when jsonb_typeof(v_cash->'paymentArchive')='array'
      then v_cash->'paymentArchive' else '[]'::jsonb end) tx
    union all
    select tx.value,2,coalesce(completed.value->>'tableName','—')
    from jsonb_each(case when jsonb_typeof(v_payload->'employeePadSessionsByEmployee')='object'
      then v_payload->'employeePadSessionsByEmployee' else '{}'::jsonb end) owners
    cross join lateral jsonb_array_elements(case when jsonb_typeof(owners.value->'completedOrders')='array'
      then owners.value->'completedOrders' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
    union all
    select tx.value,3,coalesce(completed.value->>'tableName','—')
    from jsonb_array_elements(case when jsonb_typeof(v_payload#>'{employeePadSessions,completedOrders}')='array'
      then v_payload#>'{employeePadSessions,completedOrders}' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
  ), deduplicated as (
    select distinct on (transaction->>'id') transaction,table_name
    from raw_transactions
    where nullif(btrim(transaction->>'id'),'') is not null
    order by transaction->>'id',source_priority
  ), eligible as (
    select transaction,table_name,transaction->>'id' as id,
      transaction->>'method' as method,
      case when coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;

        then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and pg_input_is_valid(transaction->>'createdAt','timestamptz')
      and (transaction->>'createdAt')::timestamptz >= v_started_at::timestamptz
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then
      v_fund_cents:=(v_cash#>>'{currentCycle,fundCents}')::bigint;
    else
      v_fund_cents:=0;
    end if;
  end if;
  if v_fund_cents>100000000000 then
    raise exception 'Cash fund amount is too large' using errcode='22023';
  end if;

  if p_record ? 'denominations' and jsonb_typeof(p_record->'denominations') is distinct from 'object' then
    raise exception 'Invalid cash denominations' using errcode='22023';
  end if;
  v_denominations:=case when jsonb_typeof(p_record->'denominations')='object' then p_record->'denominations' else '{}'::jsonb end;
  for v_denom_key,v_denom_qty in select key,value from jsonb_each_text(v_denominations) loop
    if v_denom_key not in ('50000','20000','10000','5000','2000','1000','500','200','100','50','20','10','5','2','1')
       or v_denom_qty !~ '^(0|[1-9][0-9]{0,5})$' then
      raise exception 'Invalid cash denomination count' using errcode='22023';
    end if;
    v_denom_total:=v_denom_total+v_denom_key::bigint*v_denom_qty::bigint;
  end loop;
  if v_denominations<>'{}'::jsonb and v_denom_total<>v_cash_counted_cents then
    raise exception 'Cash denomination total does not match counted cash' using errcode='22023';
  end if;

  v_reason:=left(coalesce(p_record->>'reason',''),2000);
  v_mode:=case when v_cash#>>'{settings,closureMode}'='daily' then 'daily' else 'service' end;

  -- The archive is preferred; completed-order snapshots are a fallback for
  -- older tables closed before the independent archive was introduced.
  with raw_transactions as (
    select tx.value as transaction,1 as source_priority,
      coalesce(tx.value->>'tableName','—') as table_name
    from jsonb_array_elements(case when jsonb_typeof(v_cash->'paymentArchive')='array'
      then v_cash->'paymentArchive' else '[]'::jsonb end) tx
    union all
    select tx.value,2,coalesce(completed.value->>'tableName','—')
    from jsonb_each(case when jsonb_typeof(v_payload->'employeePadSessionsByEmployee')='object'
      then v_payload->'employeePadSessionsByEmployee' else '{}'::jsonb end) owners
    cross join lateral jsonb_array_elements(case when jsonb_typeof(owners.value->'completedOrders')='array'
      then owners.value->'completedOrders' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
    union all
    select tx.value,3,coalesce(completed.value->>'tableName','—')
    from jsonb_array_elements(case when jsonb_typeof(v_payload#>'{employeePadSessions,completedOrders}')='array'
      then v_payload#>'{employeePadSessions,completedOrders}' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
  ), deduplicated as (
    select distinct on (transaction->>'id') transaction,table_name
    from raw_transactions
    where nullif(btrim(transaction->>'id'),'') is not null
    order by transaction->>'id',source_priority
  ), eligible as (
    select transaction,table_name,transaction->>'id' as id,
      transaction->>'method' as method,
      case when coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then
      v_fund_cents:=(v_cash#>>'{currentCycle,fundCents}')::bigint;
    else
      v_fund_cents:=0;
    end if;
  end if;
  if v_fund_cents>100000000000 then
    raise exception 'Cash fund amount is too large' using errcode='22023';
  end if;

  if p_record ? 'denominations' and jsonb_typeof(p_record->'denominations') is distinct from 'object' then
    raise exception 'Invalid cash denominations' using errcode='22023';
  end if;
  v_denominations:=case when jsonb_typeof(p_record->'denominations')='object' then p_record->'denominations' else '{}'::jsonb end;
  for v_denom_key,v_denom_qty in select key,value from jsonb_each_text(v_denominations) loop
    if v_denom_key not in ('50000','20000','10000','5000','2000','1000','500','200','100','50','20','10','5','2','1')
       or v_denom_qty !~ '^(0|[1-9][0-9]{0,5})$' then
      raise exception 'Invalid cash denomination count' using errcode='22023';
    end if;
    v_denom_total:=v_denom_total+v_denom_key::bigint*v_denom_qty::bigint;
  end loop;
  if v_denominations<>'{}'::jsonb and v_denom_total<>v_cash_counted_cents then
    raise exception 'Cash denomination total does not match counted cash' using errcode='22023';
  end if;

  v_reason:=left(coalesce(p_record->>'reason',''),2000);
  v_mode:=case when v_cash#>>'{settings,closureMode}'='daily' then 'daily' else 'service' end;

  -- The archive is preferred; completed-order snapshots are a fallback for
  -- older tables closed before the independent archive was introduced.
  with raw_transactions as (
    select tx.value as transaction,1 as source_priority,
      coalesce(tx.value->>'tableName','—') as table_name
    from jsonb_array_elements(case when jsonb_typeof(v_cash->'paymentArchive')='array'
      then v_cash->'paymentArchive' else '[]'::jsonb end) tx
    union all
    select tx.value,2,coalesce(completed.value->>'tableName','—')
    from jsonb_each(case when jsonb_typeof(v_payload->'employeePadSessionsByEmployee')='object'
      then v_payload->'employeePadSessionsByEmployee' else '{}'::jsonb end) owners
    cross join lateral jsonb_array_elements(case when jsonb_typeof(owners.value->'completedOrders')='array'
      then owners.value->'completedOrders' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
    union all
    select tx.value,3,coalesce(completed.value->>'tableName','—')
    from jsonb_array_elements(case when jsonb_typeof(v_payload#>'{employeePadSessions,completedOrders}')='array'
      then v_payload#>'{employeePadSessions,completedOrders}' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
  ), deduplicated as (
    select distinct on (transaction->>'id') transaction,table_name
    from raw_transactions
    where nullif(btrim(transaction->>'id'),'') is not null
    order by transaction->>'id',source_priority
  ), eligible as (
    select transaction,table_name,transaction->>'id' as id,
      transaction->>'method' as method,
      case when coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and pg_input_is_valid(transaction->>'createdAt','timestamptz')
      and (transaction->>'createdAt')::timestamptz >= v_started_at::timestamptz
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then
      v_fund_cents:=(v_cash#>>'{currentCycle,fundCents}')::bigint;
    else
      v_fund_cents:=0;
    end if;
  end if;
  if v_fund_cents>100000000000 then
    raise exception 'Cash fund amount is too large' using errcode='22023';
  end if;

  if p_record ? 'denominations' and jsonb_typeof(p_record->'denominations') is distinct from 'object' then
    raise exception 'Invalid cash denominations' using errcode='22023';
  end if;
  v_denominations:=case when jsonb_typeof(p_record->'denominations')='object' then p_record->'denominations' else '{}'::jsonb end;
  for v_denom_key,v_denom_qty in select key,value from jsonb_each_text(v_denominations) loop
    if v_denom_key not in ('50000','20000','10000','5000','2000','1000','500','200','100','50','20','10','5','2','1')
       or v_denom_qty !~ '^(0|[1-9][0-9]{0,5})$' then
      raise exception 'Invalid cash denomination count' using errcode='22023';
    end if;
    v_denom_total:=v_denom_total+v_denom_key::bigint*v_denom_qty::bigint;
  end loop;
  if v_denominations<>'{}'::jsonb and v_denom_total<>v_cash_counted_cents then
    raise exception 'Cash denomination total does not match counted cash' using errcode='22023';
  end if;

  v_reason:=left(coalesce(p_record->>'reason',''),2000);
  v_mode:=case when v_cash#>>'{settings,closureMode}'='daily' then 'daily' else 'service' end;

  -- The archive is preferred; completed-order snapshots are a fallback for
  -- older tables closed before the independent archive was introduced.
  with raw_transactions as (
    select tx.value as transaction,1 as source_priority,
      coalesce(tx.value->>'tableName','—') as table_name
    from jsonb_array_elements(case when jsonb_typeof(v_cash->'paymentArchive')='array'
      then v_cash->'paymentArchive' else '[]'::jsonb end) tx
    union all
    select tx.value,2,coalesce(completed.value->>'tableName','—')
    from jsonb_each(case when jsonb_typeof(v_payload->'employeePadSessionsByEmployee')='object'
      then v_payload->'employeePadSessionsByEmployee' else '{}'::jsonb end) owners
    cross join lateral jsonb_array_elements(case when jsonb_typeof(owners.value->'completedOrders')='array'
      then owners.value->'completedOrders' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
    union all
    select tx.value,3,coalesce(completed.value->>'tableName','—')
    from jsonb_array_elements(case when jsonb_typeof(v_payload#>'{employeePadSessions,completedOrders}')='array'
      then v_payload#>'{employeePadSessions,completedOrders}' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
  ), deduplicated as (
    select distinct on (transaction->>'id') transaction,table_name
    from raw_transactions
    where nullif(btrim(transaction->>'id'),'') is not null
    order by transaction->>'id',source_priority
  ), eligible as (
    select transaction,table_name,transaction->>'id' as id,
      transaction->>'method' as method,
      case when coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;

        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and pg_input_is_valid(transaction->>'createdAt','timestamptz')
      and (transaction->>'createdAt')::timestamptz >= v_started_at::timestamptz
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then
      v_fund_cents:=(v_cash#>>'{currentCycle,fundCents}')::bigint;
    else
      v_fund_cents:=0;
    end if;
  end if;
  if v_fund_cents>100000000000 then
    raise exception 'Cash fund amount is too large' using errcode='22023';
  end if;

  if p_record ? 'denominations' and jsonb_typeof(p_record->'denominations') is distinct from 'object' then
    raise exception 'Invalid cash denominations' using errcode='22023';
  end if;
  v_denominations:=case when jsonb_typeof(p_record->'denominations')='object' then p_record->'denominations' else '{}'::jsonb end;
  for v_denom_key,v_denom_qty in select key,value from jsonb_each_text(v_denominations) loop
    if v_denom_key not in ('50000','20000','10000','5000','2000','1000','500','200','100','50','20','10','5','2','1')
       or v_denom_qty !~ '^(0|[1-9][0-9]{0,5})$' then
      raise exception 'Invalid cash denomination count' using errcode='22023';
    end if;
    v_denom_total:=v_denom_total+v_denom_key::bigint*v_denom_qty::bigint;
  end loop;
  if v_denominations<>'{}'::jsonb and v_denom_total<>v_cash_counted_cents then
    raise exception 'Cash denomination total does not match counted cash' using errcode='22023';
  end if;

  v_reason:=left(coalesce(p_record->>'reason',''),2000);
  v_mode:=case when v_cash#>>'{settings,closureMode}'='daily' then 'daily' else 'service' end;

  -- The archive is preferred; completed-order snapshots are a fallback for
  -- older tables closed before the independent archive was introduced.
  with raw_transactions as (
    select tx.value as transaction,1 as source_priority,
      coalesce(tx.value->>'tableName','—') as table_name
    from jsonb_array_elements(case when jsonb_typeof(v_cash->'paymentArchive')='array'
      then v_cash->'paymentArchive' else '[]'::jsonb end) tx
    union all
    select tx.value,2,coalesce(completed.value->>'tableName','—')
    from jsonb_each(case when jsonb_typeof(v_payload->'employeePadSessionsByEmployee')='object'
      then v_payload->'employeePadSessionsByEmployee' else '{}'::jsonb end) owners
    cross join lateral jsonb_array_elements(case when jsonb_typeof(owners.value->'completedOrders')='array'
      then owners.value->'completedOrders' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
    union all
    select tx.value,3,coalesce(completed.value->>'tableName','—')
    from jsonb_array_elements(case when jsonb_typeof(v_payload#>'{employeePadSessions,completedOrders}')='array'
      then v_payload#>'{employeePadSessions,completedOrders}' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
  ), deduplicated as (
    select distinct on (transaction->>'id') transaction,table_name
    from raw_transactions
    where nullif(btrim(transaction->>'id'),'') is not null
    order by transaction->>'id',source_priority
  ), eligible as (
    select transaction,table_name,transaction->>'id' as id,
      transaction->>'method' as method,
      case when coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then
      v_fund_cents:=(v_cash#>>'{currentCycle,fundCents}')::bigint;
    else
      v_fund_cents:=0;
    end if;
  end if;
  if v_fund_cents>100000000000 then
    raise exception 'Cash fund amount is too large' using errcode='22023';
  end if;

  if p_record ? 'denominations' and jsonb_typeof(p_record->'denominations') is distinct from 'object' then
    raise exception 'Invalid cash denominations' using errcode='22023';
  end if;
  v_denominations:=case when jsonb_typeof(p_record->'denominations')='object' then p_record->'denominations' else '{}'::jsonb end;
  for v_denom_key,v_denom_qty in select key,value from jsonb_each_text(v_denominations) loop
    if v_denom_key not in ('50000','20000','10000','5000','2000','1000','500','200','100','50','20','10','5','2','1')
       or v_denom_qty !~ '^(0|[1-9][0-9]{0,5})$' then
      raise exception 'Invalid cash denomination count' using errcode='22023';
    end if;
    v_denom_total:=v_denom_total+v_denom_key::bigint*v_denom_qty::bigint;
  end loop;
  if v_denominations<>'{}'::jsonb and v_denom_total<>v_cash_counted_cents then
    raise exception 'Cash denomination total does not match counted cash' using errcode='22023';
  end if;

  v_reason:=left(coalesce(p_record->>'reason',''),2000);
  v_mode:=case when v_cash#>>'{settings,closureMode}'='daily' then 'daily' else 'service' end;

  -- The archive is preferred; completed-order snapshots are a fallback for
  -- older tables closed before the independent archive was introduced.
  with raw_transactions as (
    select tx.value as transaction,1 as source_priority,
      coalesce(tx.value->>'tableName','—') as table_name
    from jsonb_array_elements(case when jsonb_typeof(v_cash->'paymentArchive')='array'
      then v_cash->'paymentArchive' else '[]'::jsonb end) tx
    union all
    select tx.value,2,coalesce(completed.value->>'tableName','—')
    from jsonb_each(case when jsonb_typeof(v_payload->'employeePadSessionsByEmployee')='object'
      then v_payload->'employeePadSessionsByEmployee' else '{}'::jsonb end) owners
    cross join lateral jsonb_array_elements(case when jsonb_typeof(owners.value->'completedOrders')='array'
      then owners.value->'completedOrders' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
    union all
    select tx.value,3,coalesce(completed.value->>'tableName','—')
    from jsonb_array_elements(case when jsonb_typeof(v_payload#>'{employeePadSessions,completedOrders}')='array'
      then v_payload#>'{employeePadSessions,completedOrders}' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
  ), deduplicated as (
    select distinct on (transaction->>'id') transaction,table_name
    from raw_transactions
    where nullif(btrim(transaction->>'id'),'') is not null
    order by transaction->>'id',source_priority
  ), eligible as (
    select transaction,table_name,transaction->>'id' as id,
      transaction->>'method' as method,
      case when coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and pg_input_is_valid(transaction->>'createdAt','timestamptz')
      and (transaction->>'createdAt')::timestamptz >= v_started_at::timestamptz
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then
      v_fund_cents:=(v_cash#>>'{currentCycle,fundCents}')::bigint;
    else
      v_fund_cents:=0;
    end if;
  end if;
  if v_fund_cents>100000000000 then
    raise exception 'Cash fund amount is too large' using errcode='22023';
  end if;

  if p_record ? 'denominations' and jsonb_typeof(p_record->'denominations') is distinct from 'object' then
    raise exception 'Invalid cash denominations' using errcode='22023';
  end if;
  v_denominations:=case when jsonb_typeof(p_record->'denominations')='object' then p_record->'denominations' else '{}'::jsonb end;
  for v_denom_key,v_denom_qty in select key,value from jsonb_each_text(v_denominations) loop
    if v_denom_key not in ('50000','20000','10000','5000','2000','1000','500','200','100','50','20','10','5','2','1')
       or v_denom_qty !~ '^(0|[1-9][0-9]{0,5})$' then
      raise exception 'Invalid cash denomination count' using errcode='22023';
    end if;
    v_denom_total:=v_denom_total+v_denom_key::bigint*v_denom_qty::bigint;
  end loop;
  if v_denominations<>'{}'::jsonb and v_denom_total<>v_cash_counted_cents then
    raise exception 'Cash denomination total does not match counted cash' using errcode='22023';
  end if;

  v_reason:=left(coalesce(p_record->>'reason',''),2000);
  v_mode:=case when v_cash#>>'{settings,closureMode}'='daily' then 'daily' else 'service' end;

  -- The archive is preferred; completed-order snapshots are a fallback for
  -- older tables closed before the independent archive was introduced.
  with raw_transactions as (
    select tx.value as transaction,1 as source_priority,
      coalesce(tx.value->>'tableName','—') as table_name
    from jsonb_array_elements(case when jsonb_typeof(v_cash->'paymentArchive')='array'
      then v_cash->'paymentArchive' else '[]'::jsonb end) tx
    union all
    select tx.value,2,coalesce(completed.value->>'tableName','—')
    from jsonb_each(case when jsonb_typeof(v_payload->'employeePadSessionsByEmployee')='object'
      then v_payload->'employeePadSessionsByEmployee' else '{}'::jsonb end) owners
    cross join lateral jsonb_array_elements(case when jsonb_typeof(owners.value->'completedOrders')='array'
      then owners.value->'completedOrders' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
    union all
    select tx.value,3,coalesce(completed.value->>'tableName','—')
    from jsonb_array_elements(case when jsonb_typeof(v_payload#>'{employeePadSessions,completedOrders}')='array'
      then v_payload#>'{employeePadSessions,completedOrders}' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
  ), deduplicated as (
    select distinct on (transaction->>'id') transaction,table_name
    from raw_transactions
    where nullif(btrim(transaction->>'id'),'') is not null
    order by transaction->>'id',source_priority
  ), eligible as (
    select transaction,table_name,transaction->>'id' as id,
      transaction->>'method' as method,
      case when coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then
      v_fund_cents:=(v_cash#>>'{currentCycle,fundCents}')::bigint;
    else
      v_fund_cents:=0;
    end if;
  end if;
  if v_fund_cents>100000000000 then
    raise exception 'Cash fund amount is too large' using errcode='22023';
  end if;

  if p_record ? 'denominations' and jsonb_typeof(p_record->'denominations') is distinct from 'object' then
    raise exception 'Invalid cash denominations' using errcode='22023';
  end if;
  v_denominations:=case when jsonb_typeof(p_record->'denominations')='object' then p_record->'denominations' else '{}'::jsonb end;
  for v_denom_key,v_denom_qty in select key,value from jsonb_each_text(v_denominations) loop
    if v_denom_key not in ('50000','20000','10000','5000','2000','1000','500','200','100','50','20','10','5','2','1')
       or v_denom_qty !~ '^(0|[1-9][0-9]{0,5})$' then
      raise exception 'Invalid cash denomination count' using errcode='22023';
    end if;
    v_denom_total:=v_denom_total+v_denom_key::bigint*v_denom_qty::bigint;
  end loop;
  if v_denominations<>'{}'::jsonb and v_denom_total<>v_cash_counted_cents then
    raise exception 'Cash denomination total does not match counted cash' using errcode='22023';
  end if;

  v_reason:=left(coalesce(p_record->>'reason',''),2000);
  v_mode:=case when v_cash#>>'{settings,closureMode}'='daily' then 'daily' else 'service' end;

  -- The archive is preferred; completed-order snapshots are a fallback for
  -- older tables closed before the independent archive was introduced.
  with raw_transactions as (
    select tx.value as transaction,1 as source_priority,
      coalesce(tx.value->>'tableName','—') as table_name
    from jsonb_array_elements(case when jsonb_typeof(v_cash->'paymentArchive')='array'
      then v_cash->'paymentArchive' else '[]'::jsonb end) tx
    union all
    select tx.value,2,coalesce(completed.value->>'tableName','—')
    from jsonb_each(case when jsonb_typeof(v_payload->'employeePadSessionsByEmployee')='object'
      then v_payload->'employeePadSessionsByEmployee' else '{}'::jsonb end) owners
    cross join lateral jsonb_array_elements(case when jsonb_typeof(owners.value->'completedOrders')='array'
      then owners.value->'completedOrders' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
    union all
    select tx.value,3,coalesce(completed.value->>'tableName','—')
    from jsonb_array_elements(case when jsonb_typeof(v_payload#>'{employeePadSessions,completedOrders}')='array'
      then v_payload#>'{employeePadSessions,completedOrders}' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
  ), deduplicated as (
    select distinct on (transaction->>'id') transaction,table_name
    from raw_transactions
    where nullif(btrim(transaction->>'id'),'') is not null
    order by transaction->>'id',source_priority
  ), eligible as (
    select transaction,table_name,transaction->>'id' as id,
      transaction->>'method' as method,
      case when coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and pg_input_is_valid(transaction->>'createdAt','timestamptz')
      and (transaction->>'createdAt')::timestamptz >= v_started_at::timestamptz
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then
      v_fund_cents:=(v_cash#>>'{currentCycle,fundCents}')::bigint;
    else
      v_fund_cents:=0;
    end if;
  end if;
  if v_fund_cents>100000000000 then
    raise exception 'Cash fund amount is too large' using errcode='22023';
  end if;

  if p_record ? 'denominations' and jsonb_typeof(p_record->'denominations') is distinct from 'object' then
    raise exception 'Invalid cash denominations' using errcode='22023';
  end if;
  v_denominations:=case when jsonb_typeof(p_record->'denominations')='object' then p_record->'denominations' else '{}'::jsonb end;
  for v_denom_key,v_denom_qty in select key,value from jsonb_each_text(v_denominations) loop
    if v_denom_key not in ('50000','20000','10000','5000','2000','1000','500','200','100','50','20','10','5','2','1')
       or v_denom_qty !~ '^(0|[1-9][0-9]{0,5})$' then
      raise exception 'Invalid cash denomination count' using errcode='22023';
    end if;
    v_denom_total:=v_denom_total+v_denom_key::bigint*v_denom_qty::bigint;
  end loop;
  if v_denominations<>'{}'::jsonb and v_denom_total<>v_cash_counted_cents then
    raise exception 'Cash denomination total does not match counted cash' using errcode='22023';
  end if;

  v_reason:=left(coalesce(p_record->>'reason',''),2000);
  v_mode:=case when v_cash#>>'{settings,closureMode}'='daily' then 'daily' else 'service' end;

  -- The archive is preferred; completed-order snapshots are a fallback for
  -- older tables closed before the independent archive was introduced.
  with raw_transactions as (
    select tx.value as transaction,1 as source_priority,
      coalesce(tx.value->>'tableName','—') as table_name
    from jsonb_array_elements(case when jsonb_typeof(v_cash->'paymentArchive')='array'
      then v_cash->'paymentArchive' else '[]'::jsonb end) tx
    union all
    select tx.value,2,coalesce(completed.value->>'tableName','—')
    from jsonb_each(case when jsonb_typeof(v_payload->'employeePadSessionsByEmployee')='object'
      then v_payload->'employeePadSessionsByEmployee' else '{}'::jsonb end) owners
    cross join lateral jsonb_array_elements(case when jsonb_typeof(owners.value->'completedOrders')='array'
      then owners.value->'completedOrders' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
    union all
    select tx.value,3,coalesce(completed.value->>'tableName','—')
    from jsonb_array_elements(case when jsonb_typeof(v_payload#>'{employeePadSessions,completedOrders}')='array'
      then v_payload#>'{employeePadSessions,completedOrders}' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
  ), deduplicated as (
    select distinct on (transaction->>'id') transaction,table_name
    from raw_transactions
    where nullif(btrim(transaction->>'id'),'') is not null
    order by transaction->>'id',source_priority
  ), eligible as (
    select transaction,table_name,transaction->>'id' as id,
      transaction->>'method' as method,
      case when coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then
      v_fund_cents:=(v_cash#>>'{currentCycle,fundCents}')::bigint;
    else
      v_fund_cents:=0;
    end if;
  end if;
  if v_fund_cents>100000000000 then
    raise exception 'Cash fund amount is too large' using errcode='22023';
  end if;

  if p_record ? 'denominations' and jsonb_typeof(p_record->'denominations') is distinct from 'object' then
    raise exception 'Invalid cash denominations' using errcode='22023';
  end if;
  v_denominations:=case when jsonb_typeof(p_record->'denominations')='object' then p_record->'denominations' else '{}'::jsonb end;
  for v_denom_key,v_denom_qty in select key,value from jsonb_each_text(v_denominations) loop
    if v_denom_key not in ('50000','20000','10000','5000','2000','1000','500','200','100','50','20','10','5','2','1')
       or v_denom_qty !~ '^(0|[1-9][0-9]{0,5})$' then
      raise exception 'Invalid cash denomination count' using errcode='22023';
    end if;
    v_denom_total:=v_denom_total+v_denom_key::bigint*v_denom_qty::bigint;
  end loop;
  if v_denominations<>'{}'::jsonb and v_denom_total<>v_cash_counted_cents then
    raise exception 'Cash denomination total does not match counted cash' using errcode='22023';
  end if;

  v_reason:=left(coalesce(p_record->>'reason',''),2000);
  v_mode:=case when v_cash#>>'{settings,closureMode}'='daily' then 'daily' else 'service' end;

  -- The archive is preferred; completed-order snapshots are a fallback for
  -- older tables closed before the independent archive was introduced.
  with raw_transactions as (
    select tx.value as transaction,1 as source_priority,
      coalesce(tx.value->>'tableName','—') as table_name
    from jsonb_array_elements(case when jsonb_typeof(v_cash->'paymentArchive')='array'
      then v_cash->'paymentArchive' else '[]'::jsonb end) tx
    union all
    select tx.value,2,coalesce(completed.value->>'tableName','—')
    from jsonb_each(case when jsonb_typeof(v_payload->'employeePadSessionsByEmployee')='object'
      then v_payload->'employeePadSessionsByEmployee' else '{}'::jsonb end) owners
    cross join lateral jsonb_array_elements(case when jsonb_typeof(owners.value->'completedOrders')='array'
      then owners.value->'completedOrders' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
    union all
    select tx.value,3,coalesce(completed.value->>'tableName','—')
    from jsonb_array_elements(case when jsonb_typeof(v_payload#>'{employeePadSessions,completedOrders}')='array'
      then v_payload#>'{employeePadSessions,completedOrders}' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
  ), deduplicated as (
    select distinct on (transaction->>'id') transaction,table_name
    from raw_transactions
    where nullif(btrim(transaction->>'id'),'') is not null
    order by transaction->>'id',source_priority
  ), eligible as (
    select transaction,table_name,transaction->>'id' as id,
      transaction->>'method' as method,
      case when coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and pg_input_is_valid(transaction->>'createdAt','timestamptz')
      and (transaction->>'createdAt')::timestamptz >= v_started_at::timestamptz
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then
      v_fund_cents:=(v_cash#>>'{currentCycle,fundCents}')::bigint;
    else
      v_fund_cents:=0;
    end if;
  end if;
  if v_fund_cents>100000000000 then
    raise exception 'Cash fund amount is too large' using errcode='22023';
  end if;

  if p_record ? 'denominations' and jsonb_typeof(p_record->'denominations') is distinct from 'object' then
    raise exception 'Invalid cash denominations' using errcode='22023';
  end if;
  v_denominations:=case when jsonb_typeof(p_record->'denominations')='object' then p_record->'denominations' else '{}'::jsonb end;
  for v_denom_key,v_denom_qty in select key,value from jsonb_each_text(v_denominations) loop
    if v_denom_key not in ('50000','20000','10000','5000','2000','1000','500','200','100','50','20','10','5','2','1')
       or v_denom_qty !~ '^(0|[1-9][0-9]{0,5})$' then
      raise exception 'Invalid cash denomination count' using errcode='22023';
    end if;
    v_denom_total:=v_denom_total+v_denom_key::bigint*v_denom_qty::bigint;
  end loop;
  if v_denominations<>'{}'::jsonb and v_denom_total<>v_cash_counted_cents then
    raise exception 'Cash denomination total does not match counted cash' using errcode='22023';
  end if;

  v_reason:=left(coalesce(p_record->>'reason',''),2000);
  v_mode:=case when v_cash#>>'{settings,closureMode}'='daily' then 'daily' else 'service' end;

  -- The archive is preferred; completed-order snapshots are a fallback for
  -- older tables closed before the independent archive was introduced.
  with raw_transactions as (
    select tx.value as transaction,1 as source_priority,
      coalesce(tx.value->>'tableName','—') as table_name
    from jsonb_array_elements(case when jsonb_typeof(v_cash->'paymentArchive')='array'
      then v_cash->'paymentArchive' else '[]'::jsonb end) tx
    union all
    select tx.value,2,coalesce(completed.value->>'tableName','—')
    from jsonb_each(case when jsonb_typeof(v_payload->'employeePadSessionsByEmployee')='object'
      then v_payload->'employeePadSessionsByEmployee' else '{}'::jsonb end) owners
    cross join lateral jsonb_array_elements(case when jsonb_typeof(owners.value->'completedOrders')='array'
      then owners.value->'completedOrders' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
    union all
    select tx.value,3,coalesce(completed.value->>'tableName','—')
    from jsonb_array_elements(case when jsonb_typeof(v_payload#>'{employeePadSessions,completedOrders}')='array'
      then v_payload#>'{employeePadSessions,completedOrders}' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
  ), deduplicated as (
    select distinct on (transaction->>'id') transaction,table_name
    from raw_transactions
    where nullif(btrim(transaction->>'id'),'') is not null
    order by transaction->>'id',source_priority
  ), eligible as (
    select transaction,table_name,transaction->>'id' as id,
      transaction->>'method' as method,
      case when coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;

        then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and pg_input_is_valid(transaction->>'createdAt','timestamptz')
      and (transaction->>'createdAt')::timestamptz >= v_started_at::timestamptz
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then
      v_fund_cents:=(v_cash#>>'{currentCycle,fundCents}')::bigint;
    else
      v_fund_cents:=0;
    end if;
  end if;
  if v_fund_cents>100000000000 then
    raise exception 'Cash fund amount is too large' using errcode='22023';
  end if;

  if p_record ? 'denominations' and jsonb_typeof(p_record->'denominations') is distinct from 'object' then
    raise exception 'Invalid cash denominations' using errcode='22023';
  end if;
  v_denominations:=case when jsonb_typeof(p_record->'denominations')='object' then p_record->'denominations' else '{}'::jsonb end;
  for v_denom_key,v_denom_qty in select key,value from jsonb_each_text(v_denominations) loop
    if v_denom_key not in ('50000','20000','10000','5000','2000','1000','500','200','100','50','20','10','5','2','1')
       or v_denom_qty !~ '^(0|[1-9][0-9]{0,5})$' then
      raise exception 'Invalid cash denomination count' using errcode='22023';
    end if;
    v_denom_total:=v_denom_total+v_denom_key::bigint*v_denom_qty::bigint;
  end loop;
  if v_denominations<>'{}'::jsonb and v_denom_total<>v_cash_counted_cents then
    raise exception 'Cash denomination total does not match counted cash' using errcode='22023';
  end if;

  v_reason:=left(coalesce(p_record->>'reason',''),2000);
  v_mode:=case when v_cash#>>'{settings,closureMode}'='daily' then 'daily' else 'service' end;

  -- The archive is preferred; completed-order snapshots are a fallback for
  -- older tables closed before the independent archive was introduced.
  with raw_transactions as (
    select tx.value as transaction,1 as source_priority,
      coalesce(tx.value->>'tableName','—') as table_name
    from jsonb_array_elements(case when jsonb_typeof(v_cash->'paymentArchive')='array'
      then v_cash->'paymentArchive' else '[]'::jsonb end) tx
    union all
    select tx.value,2,coalesce(completed.value->>'tableName','—')
    from jsonb_each(case when jsonb_typeof(v_payload->'employeePadSessionsByEmployee')='object'
      then v_payload->'employeePadSessionsByEmployee' else '{}'::jsonb end) owners
    cross join lateral jsonb_array_elements(case when jsonb_typeof(owners.value->'completedOrders')='array'
      then owners.value->'completedOrders' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
    union all
    select tx.value,3,coalesce(completed.value->>'tableName','—')
    from jsonb_array_elements(case when jsonb_typeof(v_payload#>'{employeePadSessions,completedOrders}')='array'
      then v_payload#>'{employeePadSessions,completedOrders}' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
  ), deduplicated as (
    select distinct on (transaction->>'id') transaction,table_name
    from raw_transactions
    where nullif(btrim(transaction->>'id'),'') is not null
    order by transaction->>'id',source_priority
  ), eligible as (
    select transaction,table_name,transaction->>'id' as id,
      transaction->>'method' as method,
      case when coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then
      v_fund_cents:=(v_cash#>>'{currentCycle,fundCents}')::bigint;
    else
      v_fund_cents:=0;
    end if;
  end if;
  if v_fund_cents>100000000000 then
    raise exception 'Cash fund amount is too large' using errcode='22023';
  end if;

  if p_record ? 'denominations' and jsonb_typeof(p_record->'denominations') is distinct from 'object' then
    raise exception 'Invalid cash denominations' using errcode='22023';
  end if;
  v_denominations:=case when jsonb_typeof(p_record->'denominations')='object' then p_record->'denominations' else '{}'::jsonb end;
  for v_denom_key,v_denom_qty in select key,value from jsonb_each_text(v_denominations) loop
    if v_denom_key not in ('50000','20000','10000','5000','2000','1000','500','200','100','50','20','10','5','2','1')
       or v_denom_qty !~ '^(0|[1-9][0-9]{0,5})$' then
      raise exception 'Invalid cash denomination count' using errcode='22023';
    end if;
    v_denom_total:=v_denom_total+v_denom_key::bigint*v_denom_qty::bigint;
  end loop;
  if v_denominations<>'{}'::jsonb and v_denom_total<>v_cash_counted_cents then
    raise exception 'Cash denomination total does not match counted cash' using errcode='22023';
  end if;

  v_reason:=left(coalesce(p_record->>'reason',''),2000);
  v_mode:=case when v_cash#>>'{settings,closureMode}'='daily' then 'daily' else 'service' end;

  -- The archive is preferred; completed-order snapshots are a fallback for
  -- older tables closed before the independent archive was introduced.
  with raw_transactions as (
    select tx.value as transaction,1 as source_priority,
      coalesce(tx.value->>'tableName','—') as table_name
    from jsonb_array_elements(case when jsonb_typeof(v_cash->'paymentArchive')='array'
      then v_cash->'paymentArchive' else '[]'::jsonb end) tx
    union all
    select tx.value,2,coalesce(completed.value->>'tableName','—')
    from jsonb_each(case when jsonb_typeof(v_payload->'employeePadSessionsByEmployee')='object'
      then v_payload->'employeePadSessionsByEmployee' else '{}'::jsonb end) owners
    cross join lateral jsonb_array_elements(case when jsonb_typeof(owners.value->'completedOrders')='array'
      then owners.value->'completedOrders' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
    union all
    select tx.value,3,coalesce(completed.value->>'tableName','—')
    from jsonb_array_elements(case when jsonb_typeof(v_payload#>'{employeePadSessions,completedOrders}')='array'
      then v_payload#>'{employeePadSessions,completedOrders}' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
  ), deduplicated as (
    select distinct on (transaction->>'id') transaction,table_name
    from raw_transactions
    where nullif(btrim(transaction->>'id'),'') is not null
    order by transaction->>'id',source_priority
  ), eligible as (
    select transaction,table_name,transaction->>'id' as id,
      transaction->>'method' as method,
      case when coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and pg_input_is_valid(transaction->>'createdAt','timestamptz')
      and (transaction->>'createdAt')::timestamptz >= v_started_at::timestamptz
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then
      v_fund_cents:=(v_cash#>>'{currentCycle,fundCents}')::bigint;
    else
      v_fund_cents:=0;
    end if;
  end if;
  if v_fund_cents>100000000000 then
    raise exception 'Cash fund amount is too large' using errcode='22023';
  end if;

  if p_record ? 'denominations' and jsonb_typeof(p_record->'denominations') is distinct from 'object' then
    raise exception 'Invalid cash denominations' using errcode='22023';
  end if;
  v_denominations:=case when jsonb_typeof(p_record->'denominations')='object' then p_record->'denominations' else '{}'::jsonb end;
  for v_denom_key,v_denom_qty in select key,value from jsonb_each_text(v_denominations) loop
    if v_denom_key not in ('50000','20000','10000','5000','2000','1000','500','200','100','50','20','10','5','2','1')
       or v_denom_qty !~ '^(0|[1-9][0-9]{0,5})$' then
      raise exception 'Invalid cash denomination count' using errcode='22023';
    end if;
    v_denom_total:=v_denom_total+v_denom_key::bigint*v_denom_qty::bigint;
  end loop;
  if v_denominations<>'{}'::jsonb and v_denom_total<>v_cash_counted_cents then
    raise exception 'Cash denomination total does not match counted cash' using errcode='22023';
  end if;

  v_reason:=left(coalesce(p_record->>'reason',''),2000);
  v_mode:=case when v_cash#>>'{settings,closureMode}'='daily' then 'daily' else 'service' end;

  -- The archive is preferred; completed-order snapshots are a fallback for
  -- older tables closed before the independent archive was introduced.
  with raw_transactions as (
    select tx.value as transaction,1 as source_priority,
      coalesce(tx.value->>'tableName','—') as table_name
    from jsonb_array_elements(case when jsonb_typeof(v_cash->'paymentArchive')='array'
      then v_cash->'paymentArchive' else '[]'::jsonb end) tx
    union all
    select tx.value,2,coalesce(completed.value->>'tableName','—')
    from jsonb_each(case when jsonb_typeof(v_payload->'employeePadSessionsByEmployee')='object'
      then v_payload->'employeePadSessionsByEmployee' else '{}'::jsonb end) owners
    cross join lateral jsonb_array_elements(case when jsonb_typeof(owners.value->'completedOrders')='array'
      then owners.value->'completedOrders' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
    union all
    select tx.value,3,coalesce(completed.value->>'tableName','—')
    from jsonb_array_elements(case when jsonb_typeof(v_payload#>'{employeePadSessions,completedOrders}')='array'
      then v_payload#>'{employeePadSessions,completedOrders}' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
  ), deduplicated as (
    select distinct on (transaction->>'id') transaction,table_name
    from raw_transactions
    where nullif(btrim(transaction->>'id'),'') is not null
    order by transaction->>'id',source_priority
  ), eligible as (
    select transaction,table_name,transaction->>'id' as id,
      transaction->>'method' as method,
      case when coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;

        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and pg_input_is_valid(transaction->>'createdAt','timestamptz')
      and (transaction->>'createdAt')::timestamptz >= v_started_at::timestamptz
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then
      v_fund_cents:=(v_cash#>>'{currentCycle,fundCents}')::bigint;
    else
      v_fund_cents:=0;
    end if;
  end if;
  if v_fund_cents>100000000000 then
    raise exception 'Cash fund amount is too large' using errcode='22023';
  end if;

  if p_record ? 'denominations' and jsonb_typeof(p_record->'denominations') is distinct from 'object' then
    raise exception 'Invalid cash denominations' using errcode='22023';
  end if;
  v_denominations:=case when jsonb_typeof(p_record->'denominations')='object' then p_record->'denominations' else '{}'::jsonb end;
  for v_denom_key,v_denom_qty in select key,value from jsonb_each_text(v_denominations) loop
    if v_denom_key not in ('50000','20000','10000','5000','2000','1000','500','200','100','50','20','10','5','2','1')
       or v_denom_qty !~ '^(0|[1-9][0-9]{0,5})$' then
      raise exception 'Invalid cash denomination count' using errcode='22023';
    end if;
    v_denom_total:=v_denom_total+v_denom_key::bigint*v_denom_qty::bigint;
  end loop;
  if v_denominations<>'{}'::jsonb and v_denom_total<>v_cash_counted_cents then
    raise exception 'Cash denomination total does not match counted cash' using errcode='22023';
  end if;

  v_reason:=left(coalesce(p_record->>'reason',''),2000);
  v_mode:=case when v_cash#>>'{settings,closureMode}'='daily' then 'daily' else 'service' end;

  -- The archive is preferred; completed-order snapshots are a fallback for
  -- older tables closed before the independent archive was introduced.
  with raw_transactions as (
    select tx.value as transaction,1 as source_priority,
      coalesce(tx.value->>'tableName','—') as table_name
    from jsonb_array_elements(case when jsonb_typeof(v_cash->'paymentArchive')='array'
      then v_cash->'paymentArchive' else '[]'::jsonb end) tx
    union all
    select tx.value,2,coalesce(completed.value->>'tableName','—')
    from jsonb_each(case when jsonb_typeof(v_payload->'employeePadSessionsByEmployee')='object'
      then v_payload->'employeePadSessionsByEmployee' else '{}'::jsonb end) owners
    cross join lateral jsonb_array_elements(case when jsonb_typeof(owners.value->'completedOrders')='array'
      then owners.value->'completedOrders' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
    union all
    select tx.value,3,coalesce(completed.value->>'tableName','—')
    from jsonb_array_elements(case when jsonb_typeof(v_payload#>'{employeePadSessions,completedOrders}')='array'
      then v_payload#>'{employeePadSessions,completedOrders}' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
  ), deduplicated as (
    select distinct on (transaction->>'id') transaction,table_name
    from raw_transactions
    where nullif(btrim(transaction->>'id'),'') is not null
    order by transaction->>'id',source_priority
  ), eligible as (
    select transaction,table_name,transaction->>'id' as id,
      transaction->>'method' as method,
      case when coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then
      v_fund_cents:=(v_cash#>>'{currentCycle,fundCents}')::bigint;
    else
      v_fund_cents:=0;
    end if;
  end if;
  if v_fund_cents>100000000000 then
    raise exception 'Cash fund amount is too large' using errcode='22023';
  end if;

  if p_record ? 'denominations' and jsonb_typeof(p_record->'denominations') is distinct from 'object' then
    raise exception 'Invalid cash denominations' using errcode='22023';
  end if;
  v_denominations:=case when jsonb_typeof(p_record->'denominations')='object' then p_record->'denominations' else '{}'::jsonb end;
  for v_denom_key,v_denom_qty in select key,value from jsonb_each_text(v_denominations) loop
    if v_denom_key not in ('50000','20000','10000','5000','2000','1000','500','200','100','50','20','10','5','2','1')
       or v_denom_qty !~ '^(0|[1-9][0-9]{0,5})$' then
      raise exception 'Invalid cash denomination count' using errcode='22023';
    end if;
    v_denom_total:=v_denom_total+v_denom_key::bigint*v_denom_qty::bigint;
  end loop;
  if v_denominations<>'{}'::jsonb and v_denom_total<>v_cash_counted_cents then
    raise exception 'Cash denomination total does not match counted cash' using errcode='22023';
  end if;

  v_reason:=left(coalesce(p_record->>'reason',''),2000);
  v_mode:=case when v_cash#>>'{settings,closureMode}'='daily' then 'daily' else 'service' end;

  -- The archive is preferred; completed-order snapshots are a fallback for
  -- older tables closed before the independent archive was introduced.
  with raw_transactions as (
    select tx.value as transaction,1 as source_priority,
      coalesce(tx.value->>'tableName','—') as table_name
    from jsonb_array_elements(case when jsonb_typeof(v_cash->'paymentArchive')='array'
      then v_cash->'paymentArchive' else '[]'::jsonb end) tx
    union all
    select tx.value,2,coalesce(completed.value->>'tableName','—')
    from jsonb_each(case when jsonb_typeof(v_payload->'employeePadSessionsByEmployee')='object'
      then v_payload->'employeePadSessionsByEmployee' else '{}'::jsonb end) owners
    cross join lateral jsonb_array_elements(case when jsonb_typeof(owners.value->'completedOrders')='array'
      then owners.value->'completedOrders' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
    union all
    select tx.value,3,coalesce(completed.value->>'tableName','—')
    from jsonb_array_elements(case when jsonb_typeof(v_payload#>'{employeePadSessions,completedOrders}')='array'
      then v_payload#>'{employeePadSessions,completedOrders}' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
  ), deduplicated as (
    select distinct on (transaction->>'id') transaction,table_name
    from raw_transactions
    where nullif(btrim(transaction->>'id'),'') is not null
    order by transaction->>'id',source_priority
  ), eligible as (
    select transaction,table_name,transaction->>'id' as id,
      transaction->>'method' as method,
      case when coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and pg_input_is_valid(transaction->>'createdAt','timestamptz')
      and (transaction->>'createdAt')::timestamptz >= v_started_at::timestamptz
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then
      v_fund_cents:=(v_cash#>>'{currentCycle,fundCents}')::bigint;
    else
      v_fund_cents:=0;
    end if;
  end if;
  if v_fund_cents>100000000000 then
    raise exception 'Cash fund amount is too large' using errcode='22023';
  end if;

  if p_record ? 'denominations' and jsonb_typeof(p_record->'denominations') is distinct from 'object' then
    raise exception 'Invalid cash denominations' using errcode='22023';
  end if;
  v_denominations:=case when jsonb_typeof(p_record->'denominations')='object' then p_record->'denominations' else '{}'::jsonb end;
  for v_denom_key,v_denom_qty in select key,value from jsonb_each_text(v_denominations) loop
    if v_denom_key not in ('50000','20000','10000','5000','2000','1000','500','200','100','50','20','10','5','2','1')
       or v_denom_qty !~ '^(0|[1-9][0-9]{0,5})$' then
      raise exception 'Invalid cash denomination count' using errcode='22023';
    end if;
    v_denom_total:=v_denom_total+v_denom_key::bigint*v_denom_qty::bigint;
  end loop;
  if v_denominations<>'{}'::jsonb and v_denom_total<>v_cash_counted_cents then
    raise exception 'Cash denomination total does not match counted cash' using errcode='22023';
  end if;

  v_reason:=left(coalesce(p_record->>'reason',''),2000);
  v_mode:=case when v_cash#>>'{settings,closureMode}'='daily' then 'daily' else 'service' end;

  -- The archive is preferred; completed-order snapshots are a fallback for
  -- older tables closed before the independent archive was introduced.
  with raw_transactions as (
    select tx.value as transaction,1 as source_priority,
      coalesce(tx.value->>'tableName','—') as table_name
    from jsonb_array_elements(case when jsonb_typeof(v_cash->'paymentArchive')='array'
      then v_cash->'paymentArchive' else '[]'::jsonb end) tx
    union all
    select tx.value,2,coalesce(completed.value->>'tableName','—')
    from jsonb_each(case when jsonb_typeof(v_payload->'employeePadSessionsByEmployee')='object'
      then v_payload->'employeePadSessionsByEmployee' else '{}'::jsonb end) owners
    cross join lateral jsonb_array_elements(case when jsonb_typeof(owners.value->'completedOrders')='array'
      then owners.value->'completedOrders' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
    union all
    select tx.value,3,coalesce(completed.value->>'tableName','—')
    from jsonb_array_elements(case when jsonb_typeof(v_payload#>'{employeePadSessions,completedOrders}')='array'
      then v_payload#>'{employeePadSessions,completedOrders}' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
  ), deduplicated as (
    select distinct on (transaction->>'id') transaction,table_name
    from raw_transactions
    where nullif(btrim(transaction->>'id'),'') is not null
    order by transaction->>'id',source_priority
  ), eligible as (
    select transaction,table_name,transaction->>'id' as id,
      transaction->>'method' as method,
      case when coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;

        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and pg_input_is_valid(transaction->>'createdAt','timestamptz')
      and (transaction->>'createdAt')::timestamptz >= v_started_at::timestamptz
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then
      v_fund_cents:=(v_cash#>>'{currentCycle,fundCents}')::bigint;
    else
      v_fund_cents:=0;
    end if;
  end if;
  if v_fund_cents>100000000000 then
    raise exception 'Cash fund amount is too large' using errcode='22023';
  end if;

  if p_record ? 'denominations' and jsonb_typeof(p_record->'denominations') is distinct from 'object' then
    raise exception 'Invalid cash denominations' using errcode='22023';
  end if;
  v_denominations:=case when jsonb_typeof(p_record->'denominations')='object' then p_record->'denominations' else '{}'::jsonb end;
  for v_denom_key,v_denom_qty in select key,value from jsonb_each_text(v_denominations) loop
    if v_denom_key not in ('50000','20000','10000','5000','2000','1000','500','200','100','50','20','10','5','2','1')
       or v_denom_qty !~ '^(0|[1-9][0-9]{0,5})$' then
      raise exception 'Invalid cash denomination count' using errcode='22023';
    end if;
    v_denom_total:=v_denom_total+v_denom_key::bigint*v_denom_qty::bigint;
  end loop;
  if v_denominations<>'{}'::jsonb and v_denom_total<>v_cash_counted_cents then
    raise exception 'Cash denomination total does not match counted cash' using errcode='22023';
  end if;

  v_reason:=left(coalesce(p_record->>'reason',''),2000);
  v_mode:=case when v_cash#>>'{settings,closureMode}'='daily' then 'daily' else 'service' end;

  -- The archive is preferred; completed-order snapshots are a fallback for
  -- older tables closed before the independent archive was introduced.
  with raw_transactions as (
    select tx.value as transaction,1 as source_priority,
      coalesce(tx.value->>'tableName','—') as table_name
    from jsonb_array_elements(case when jsonb_typeof(v_cash->'paymentArchive')='array'
      then v_cash->'paymentArchive' else '[]'::jsonb end) tx
    union all
    select tx.value,2,coalesce(completed.value->>'tableName','—')
    from jsonb_each(case when jsonb_typeof(v_payload->'employeePadSessionsByEmployee')='object'
      then v_payload->'employeePadSessionsByEmployee' else '{}'::jsonb end) owners
    cross join lateral jsonb_array_elements(case when jsonb_typeof(owners.value->'completedOrders')='array'
      then owners.value->'completedOrders' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
    union all
    select tx.value,3,coalesce(completed.value->>'tableName','—')
    from jsonb_array_elements(case when jsonb_typeof(v_payload#>'{employeePadSessions,completedOrders}')='array'
      then v_payload#>'{employeePadSessions,completedOrders}' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
  ), deduplicated as (
    select distinct on (transaction->>'id') transaction,table_name
    from raw_transactions
    where nullif(btrim(transaction->>'id'),'') is not null
    order by transaction->>'id',source_priority
  ), eligible as (
    select transaction,table_name,transaction->>'id' as id,
      transaction->>'method' as method,
      case when coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then
      v_fund_cents:=(v_cash#>>'{currentCycle,fundCents}')::bigint;
    else
      v_fund_cents:=0;
    end if;
  end if;
  if v_fund_cents>100000000000 then
    raise exception 'Cash fund amount is too large' using errcode='22023';
  end if;

  if p_record ? 'denominations' and jsonb_typeof(p_record->'denominations') is distinct from 'object' then
    raise exception 'Invalid cash denominations' using errcode='22023';
  end if;
  v_denominations:=case when jsonb_typeof(p_record->'denominations')='object' then p_record->'denominations' else '{}'::jsonb end;
  for v_denom_key,v_denom_qty in select key,value from jsonb_each_text(v_denominations) loop
    if v_denom_key not in ('50000','20000','10000','5000','2000','1000','500','200','100','50','20','10','5','2','1')
       or v_denom_qty !~ '^(0|[1-9][0-9]{0,5})$' then
      raise exception 'Invalid cash denomination count' using errcode='22023';
    end if;
    v_denom_total:=v_denom_total+v_denom_key::bigint*v_denom_qty::bigint;
  end loop;
  if v_denominations<>'{}'::jsonb and v_denom_total<>v_cash_counted_cents then
    raise exception 'Cash denomination total does not match counted cash' using errcode='22023';
  end if;

  v_reason:=left(coalesce(p_record->>'reason',''),2000);
  v_mode:=case when v_cash#>>'{settings,closureMode}'='daily' then 'daily' else 'service' end;

  -- The archive is preferred; completed-order snapshots are a fallback for
  -- older tables closed before the independent archive was introduced.
  with raw_transactions as (
    select tx.value as transaction,1 as source_priority,
      coalesce(tx.value->>'tableName','—') as table_name
    from jsonb_array_elements(case when jsonb_typeof(v_cash->'paymentArchive')='array'
      then v_cash->'paymentArchive' else '[]'::jsonb end) tx
    union all
    select tx.value,2,coalesce(completed.value->>'tableName','—')
    from jsonb_each(case when jsonb_typeof(v_payload->'employeePadSessionsByEmployee')='object'
      then v_payload->'employeePadSessionsByEmployee' else '{}'::jsonb end) owners
    cross join lateral jsonb_array_elements(case when jsonb_typeof(owners.value->'completedOrders')='array'
      then owners.value->'completedOrders' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
    union all
    select tx.value,3,coalesce(completed.value->>'tableName','—')
    from jsonb_array_elements(case when jsonb_typeof(v_payload#>'{employeePadSessions,completedOrders}')='array'
      then v_payload#>'{employeePadSessions,completedOrders}' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
  ), deduplicated as (
    select distinct on (transaction->>'id') transaction,table_name
    from raw_transactions
    where nullif(btrim(transaction->>'id'),'') is not null
    order by transaction->>'id',source_priority
  ), eligible as (
    select transaction,table_name,transaction->>'id' as id,
      transaction->>'method' as method,
      case when coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and pg_input_is_valid(transaction->>'createdAt','timestamptz')
      and (transaction->>'createdAt')::timestamptz >= v_started_at::timestamptz
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then
      v_fund_cents:=(v_cash#>>'{currentCycle,fundCents}')::bigint;
    else
      v_fund_cents:=0;
    end if;
  end if;
  if v_fund_cents>100000000000 then
    raise exception 'Cash fund amount is too large' using errcode='22023';
  end if;

  if p_record ? 'denominations' and jsonb_typeof(p_record->'denominations') is distinct from 'object' then
    raise exception 'Invalid cash denominations' using errcode='22023';
  end if;
  v_denominations:=case when jsonb_typeof(p_record->'denominations')='object' then p_record->'denominations' else '{}'::jsonb end;
  for v_denom_key,v_denom_qty in select key,value from jsonb_each_text(v_denominations) loop
    if v_denom_key not in ('50000','20000','10000','5000','2000','1000','500','200','100','50','20','10','5','2','1')
       or v_denom_qty !~ '^(0|[1-9][0-9]{0,5})$' then
      raise exception 'Invalid cash denomination count' using errcode='22023';
    end if;
    v_denom_total:=v_denom_total+v_denom_key::bigint*v_denom_qty::bigint;
  end loop;
  if v_denominations<>'{}'::jsonb and v_denom_total<>v_cash_counted_cents then
    raise exception 'Cash denomination total does not match counted cash' using errcode='22023';
  end if;

  v_reason:=left(coalesce(p_record->>'reason',''),2000);
  v_mode:=case when v_cash#>>'{settings,closureMode}'='daily' then 'daily' else 'service' end;

  -- The archive is preferred; completed-order snapshots are a fallback for
  -- older tables closed before the independent archive was introduced.
  with raw_transactions as (
    select tx.value as transaction,1 as source_priority,
      coalesce(tx.value->>'tableName','—') as table_name
    from jsonb_array_elements(case when jsonb_typeof(v_cash->'paymentArchive')='array'
      then v_cash->'paymentArchive' else '[]'::jsonb end) tx
    union all
    select tx.value,2,coalesce(completed.value->>'tableName','—')
    from jsonb_each(case when jsonb_typeof(v_payload->'employeePadSessionsByEmployee')='object'
      then v_payload->'employeePadSessionsByEmployee' else '{}'::jsonb end) owners
    cross join lateral jsonb_array_elements(case when jsonb_typeof(owners.value->'completedOrders')='array'
      then owners.value->'completedOrders' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
    union all
    select tx.value,3,coalesce(completed.value->>'tableName','—')
    from jsonb_array_elements(case when jsonb_typeof(v_payload#>'{employeePadSessions,completedOrders}')='array'
      then v_payload#>'{employeePadSessions,completedOrders}' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
  ), deduplicated as (
    select distinct on (transaction->>'id') transaction,table_name
    from raw_transactions
    where nullif(btrim(transaction->>'id'),'') is not null
    order by transaction->>'id',source_priority
  ), eligible as (
    select transaction,table_name,transaction->>'id' as id,
      transaction->>'method' as method,
      case when coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;

        then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and pg_input_is_valid(transaction->>'createdAt','timestamptz')
      and (transaction->>'createdAt')::timestamptz >= v_started_at::timestamptz
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then
      v_fund_cents:=(v_cash#>>'{currentCycle,fundCents}')::bigint;
    else
      v_fund_cents:=0;
    end if;
  end if;
  if v_fund_cents>100000000000 then
    raise exception 'Cash fund amount is too large' using errcode='22023';
  end if;

  if p_record ? 'denominations' and jsonb_typeof(p_record->'denominations') is distinct from 'object' then
    raise exception 'Invalid cash denominations' using errcode='22023';
  end if;
  v_denominations:=case when jsonb_typeof(p_record->'denominations')='object' then p_record->'denominations' else '{}'::jsonb end;
  for v_denom_key,v_denom_qty in select key,value from jsonb_each_text(v_denominations) loop
    if v_denom_key not in ('50000','20000','10000','5000','2000','1000','500','200','100','50','20','10','5','2','1')
       or v_denom_qty !~ '^(0|[1-9][0-9]{0,5})$' then
      raise exception 'Invalid cash denomination count' using errcode='22023';
    end if;
    v_denom_total:=v_denom_total+v_denom_key::bigint*v_denom_qty::bigint;
  end loop;
  if v_denominations<>'{}'::jsonb and v_denom_total<>v_cash_counted_cents then
    raise exception 'Cash denomination total does not match counted cash' using errcode='22023';
  end if;

  v_reason:=left(coalesce(p_record->>'reason',''),2000);
  v_mode:=case when v_cash#>>'{settings,closureMode}'='daily' then 'daily' else 'service' end;

  -- The archive is preferred; completed-order snapshots are a fallback for
  -- older tables closed before the independent archive was introduced.
  with raw_transactions as (
    select tx.value as transaction,1 as source_priority,
      coalesce(tx.value->>'tableName','—') as table_name
    from jsonb_array_elements(case when jsonb_typeof(v_cash->'paymentArchive')='array'
      then v_cash->'paymentArchive' else '[]'::jsonb end) tx
    union all
    select tx.value,2,coalesce(completed.value->>'tableName','—')
    from jsonb_each(case when jsonb_typeof(v_payload->'employeePadSessionsByEmployee')='object'
      then v_payload->'employeePadSessionsByEmployee' else '{}'::jsonb end) owners
    cross join lateral jsonb_array_elements(case when jsonb_typeof(owners.value->'completedOrders')='array'
      then owners.value->'completedOrders' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
    union all
    select tx.value,3,coalesce(completed.value->>'tableName','—')
    from jsonb_array_elements(case when jsonb_typeof(v_payload#>'{employeePadSessions,completedOrders}')='array'
      then v_payload#>'{employeePadSessions,completedOrders}' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
  ), deduplicated as (
    select distinct on (transaction->>'id') transaction,table_name
    from raw_transactions
    where nullif(btrim(transaction->>'id'),'') is not null
    order by transaction->>'id',source_priority
  ), eligible as (
    select transaction,table_name,transaction->>'id' as id,
      transaction->>'method' as method,
      case when coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then
      v_fund_cents:=(v_cash#>>'{currentCycle,fundCents}')::bigint;
    else
      v_fund_cents:=0;
    end if;
  end if;
  if v_fund_cents>100000000000 then
    raise exception 'Cash fund amount is too large' using errcode='22023';
  end if;

  if p_record ? 'denominations' and jsonb_typeof(p_record->'denominations') is distinct from 'object' then
    raise exception 'Invalid cash denominations' using errcode='22023';
  end if;
  v_denominations:=case when jsonb_typeof(p_record->'denominations')='object' then p_record->'denominations' else '{}'::jsonb end;
  for v_denom_key,v_denom_qty in select key,value from jsonb_each_text(v_denominations) loop
    if v_denom_key not in ('50000','20000','10000','5000','2000','1000','500','200','100','50','20','10','5','2','1')
       or v_denom_qty !~ '^(0|[1-9][0-9]{0,5})$' then
      raise exception 'Invalid cash denomination count' using errcode='22023';
    end if;
    v_denom_total:=v_denom_total+v_denom_key::bigint*v_denom_qty::bigint;
  end loop;
  if v_denominations<>'{}'::jsonb and v_denom_total<>v_cash_counted_cents then
    raise exception 'Cash denomination total does not match counted cash' using errcode='22023';
  end if;

  v_reason:=left(coalesce(p_record->>'reason',''),2000);
  v_mode:=case when v_cash#>>'{settings,closureMode}'='daily' then 'daily' else 'service' end;

  -- The archive is preferred; completed-order snapshots are a fallback for
  -- older tables closed before the independent archive was introduced.
  with raw_transactions as (
    select tx.value as transaction,1 as source_priority,
      coalesce(tx.value->>'tableName','—') as table_name
    from jsonb_array_elements(case when jsonb_typeof(v_cash->'paymentArchive')='array'
      then v_cash->'paymentArchive' else '[]'::jsonb end) tx
    union all
    select tx.value,2,coalesce(completed.value->>'tableName','—')
    from jsonb_each(case when jsonb_typeof(v_payload->'employeePadSessionsByEmployee')='object'
      then v_payload->'employeePadSessionsByEmployee' else '{}'::jsonb end) owners
    cross join lateral jsonb_array_elements(case when jsonb_typeof(owners.value->'completedOrders')='array'
      then owners.value->'completedOrders' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
    union all
    select tx.value,3,coalesce(completed.value->>'tableName','—')
    from jsonb_array_elements(case when jsonb_typeof(v_payload#>'{employeePadSessions,completedOrders}')='array'
      then v_payload#>'{employeePadSessions,completedOrders}' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
  ), deduplicated as (
    select distinct on (transaction->>'id') transaction,table_name
    from raw_transactions
    where nullif(btrim(transaction->>'id'),'') is not null
    order by transaction->>'id',source_priority
  ), eligible as (
    select transaction,table_name,transaction->>'id' as id,
      transaction->>'method' as method,
      case when coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and pg_input_is_valid(transaction->>'createdAt','timestamptz')
      and (transaction->>'createdAt')::timestamptz >= v_started_at::timestamptz
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then
      v_fund_cents:=(v_cash#>>'{currentCycle,fundCents}')::bigint;
    else
      v_fund_cents:=0;
    end if;
  end if;
  if v_fund_cents>100000000000 then
    raise exception 'Cash fund amount is too large' using errcode='22023';
  end if;

  if p_record ? 'denominations' and jsonb_typeof(p_record->'denominations') is distinct from 'object' then
    raise exception 'Invalid cash denominations' using errcode='22023';
  end if;
  v_denominations:=case when jsonb_typeof(p_record->'denominations')='object' then p_record->'denominations' else '{}'::jsonb end;
  for v_denom_key,v_denom_qty in select key,value from jsonb_each_text(v_denominations) loop
    if v_denom_key not in ('50000','20000','10000','5000','2000','1000','500','200','100','50','20','10','5','2','1')
       or v_denom_qty !~ '^(0|[1-9][0-9]{0,5})$' then
      raise exception 'Invalid cash denomination count' using errcode='22023';
    end if;
    v_denom_total:=v_denom_total+v_denom_key::bigint*v_denom_qty::bigint;
  end loop;
  if v_denominations<>'{}'::jsonb and v_denom_total<>v_cash_counted_cents then
    raise exception 'Cash denomination total does not match counted cash' using errcode='22023';
  end if;

  v_reason:=left(coalesce(p_record->>'reason',''),2000);
  v_mode:=case when v_cash#>>'{settings,closureMode}'='daily' then 'daily' else 'service' end;

  -- The archive is preferred; completed-order snapshots are a fallback for
  -- older tables closed before the independent archive was introduced.
  with raw_transactions as (
    select tx.value as transaction,1 as source_priority,
      coalesce(tx.value->>'tableName','—') as table_name
    from jsonb_array_elements(case when jsonb_typeof(v_cash->'paymentArchive')='array'
      then v_cash->'paymentArchive' else '[]'::jsonb end) tx
    union all
    select tx.value,2,coalesce(completed.value->>'tableName','—')
    from jsonb_each(case when jsonb_typeof(v_payload->'employeePadSessionsByEmployee')='object'
      then v_payload->'employeePadSessionsByEmployee' else '{}'::jsonb end) owners
    cross join lateral jsonb_array_elements(case when jsonb_typeof(owners.value->'completedOrders')='array'
      then owners.value->'completedOrders' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
    union all
    select tx.value,3,coalesce(completed.value->>'tableName','—')
    from jsonb_array_elements(case when jsonb_typeof(v_payload#>'{employeePadSessions,completedOrders}')='array'
      then v_payload#>'{employeePadSessions,completedOrders}' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
  ), deduplicated as (
    select distinct on (transaction->>'id') transaction,table_name
    from raw_transactions
    where nullif(btrim(transaction->>'id'),'') is not null
    order by transaction->>'id',source_priority
  ), eligible as (
    select transaction,table_name,transaction->>'id' as id,
      transaction->>'method' as method,
      case when coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;

        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and pg_input_is_valid(transaction->>'createdAt','timestamptz')
      and (transaction->>'createdAt')::timestamptz >= v_started_at::timestamptz
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then
      v_fund_cents:=(v_cash#>>'{currentCycle,fundCents}')::bigint;
    else
      v_fund_cents:=0;
    end if;
  end if;
  if v_fund_cents>100000000000 then
    raise exception 'Cash fund amount is too large' using errcode='22023';
  end if;

  if p_record ? 'denominations' and jsonb_typeof(p_record->'denominations') is distinct from 'object' then
    raise exception 'Invalid cash denominations' using errcode='22023';
  end if;
  v_denominations:=case when jsonb_typeof(p_record->'denominations')='object' then p_record->'denominations' else '{}'::jsonb end;
  for v_denom_key,v_denom_qty in select key,value from jsonb_each_text(v_denominations) loop
    if v_denom_key not in ('50000','20000','10000','5000','2000','1000','500','200','100','50','20','10','5','2','1')
       or v_denom_qty !~ '^(0|[1-9][0-9]{0,5})$' then
      raise exception 'Invalid cash denomination count' using errcode='22023';
    end if;
    v_denom_total:=v_denom_total+v_denom_key::bigint*v_denom_qty::bigint;
  end loop;
  if v_denominations<>'{}'::jsonb and v_denom_total<>v_cash_counted_cents then
    raise exception 'Cash denomination total does not match counted cash' using errcode='22023';
  end if;

  v_reason:=left(coalesce(p_record->>'reason',''),2000);
  v_mode:=case when v_cash#>>'{settings,closureMode}'='daily' then 'daily' else 'service' end;

  -- The archive is preferred; completed-order snapshots are a fallback for
  -- older tables closed before the independent archive was introduced.
  with raw_transactions as (
    select tx.value as transaction,1 as source_priority,
      coalesce(tx.value->>'tableName','—') as table_name
    from jsonb_array_elements(case when jsonb_typeof(v_cash->'paymentArchive')='array'
      then v_cash->'paymentArchive' else '[]'::jsonb end) tx
    union all
    select tx.value,2,coalesce(completed.value->>'tableName','—')
    from jsonb_each(case when jsonb_typeof(v_payload->'employeePadSessionsByEmployee')='object'
      then v_payload->'employeePadSessionsByEmployee' else '{}'::jsonb end) owners
    cross join lateral jsonb_array_elements(case when jsonb_typeof(owners.value->'completedOrders')='array'
      then owners.value->'completedOrders' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
    union all
    select tx.value,3,coalesce(completed.value->>'tableName','—')
    from jsonb_array_elements(case when jsonb_typeof(v_payload#>'{employeePadSessions,completedOrders}')='array'
      then v_payload#>'{employeePadSessions,completedOrders}' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
  ), deduplicated as (
    select distinct on (transaction->>'id') transaction,table_name
    from raw_transactions
    where nullif(btrim(transaction->>'id'),'') is not null
    order by transaction->>'id',source_priority
  ), eligible as (
    select transaction,table_name,transaction->>'id' as id,
      transaction->>'method' as method,
      case when coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then
      v_fund_cents:=(v_cash#>>'{currentCycle,fundCents}')::bigint;
    else
      v_fund_cents:=0;
    end if;
  end if;
  if v_fund_cents>100000000000 then
    raise exception 'Cash fund amount is too large' using errcode='22023';
  end if;

  if p_record ? 'denominations' and jsonb_typeof(p_record->'denominations') is distinct from 'object' then
    raise exception 'Invalid cash denominations' using errcode='22023';
  end if;
  v_denominations:=case when jsonb_typeof(p_record->'denominations')='object' then p_record->'denominations' else '{}'::jsonb end;
  for v_denom_key,v_denom_qty in select key,value from jsonb_each_text(v_denominations) loop
    if v_denom_key not in ('50000','20000','10000','5000','2000','1000','500','200','100','50','20','10','5','2','1')
       or v_denom_qty !~ '^(0|[1-9][0-9]{0,5})$' then
      raise exception 'Invalid cash denomination count' using errcode='22023';
    end if;
    v_denom_total:=v_denom_total+v_denom_key::bigint*v_denom_qty::bigint;
  end loop;
  if v_denominations<>'{}'::jsonb and v_denom_total<>v_cash_counted_cents then
    raise exception 'Cash denomination total does not match counted cash' using errcode='22023';
  end if;

  v_reason:=left(coalesce(p_record->>'reason',''),2000);
  v_mode:=case when v_cash#>>'{settings,closureMode}'='daily' then 'daily' else 'service' end;

  -- The archive is preferred; completed-order snapshots are a fallback for
  -- older tables closed before the independent archive was introduced.
  with raw_transactions as (
    select tx.value as transaction,1 as source_priority,
      coalesce(tx.value->>'tableName','—') as table_name
    from jsonb_array_elements(case when jsonb_typeof(v_cash->'paymentArchive')='array'
      then v_cash->'paymentArchive' else '[]'::jsonb end) tx
    union all
    select tx.value,2,coalesce(completed.value->>'tableName','—')
    from jsonb_each(case when jsonb_typeof(v_payload->'employeePadSessionsByEmployee')='object'
      then v_payload->'employeePadSessionsByEmployee' else '{}'::jsonb end) owners
    cross join lateral jsonb_array_elements(case when jsonb_typeof(owners.value->'completedOrders')='array'
      then owners.value->'completedOrders' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
    union all
    select tx.value,3,coalesce(completed.value->>'tableName','—')
    from jsonb_array_elements(case when jsonb_typeof(v_payload#>'{employeePadSessions,completedOrders}')='array'
      then v_payload#>'{employeePadSessions,completedOrders}' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
  ), deduplicated as (
    select distinct on (transaction->>'id') transaction,table_name
    from raw_transactions
    where nullif(btrim(transaction->>'id'),'') is not null
    order by transaction->>'id',source_priority
  ), eligible as (
    select transaction,table_name,transaction->>'id' as id,
      transaction->>'method' as method,
      case when coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and pg_input_is_valid(transaction->>'createdAt','timestamptz')
      and (transaction->>'createdAt')::timestamptz >= v_started_at::timestamptz
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then
      v_fund_cents:=(v_cash#>>'{currentCycle,fundCents}')::bigint;
    else
      v_fund_cents:=0;
    end if;
  end if;
  if v_fund_cents>100000000000 then
    raise exception 'Cash fund amount is too large' using errcode='22023';
  end if;

  if p_record ? 'denominations' and jsonb_typeof(p_record->'denominations') is distinct from 'object' then
    raise exception 'Invalid cash denominations' using errcode='22023';
  end if;
  v_denominations:=case when jsonb_typeof(p_record->'denominations')='object' then p_record->'denominations' else '{}'::jsonb end;
  for v_denom_key,v_denom_qty in select key,value from jsonb_each_text(v_denominations) loop
    if v_denom_key not in ('50000','20000','10000','5000','2000','1000','500','200','100','50','20','10','5','2','1')
       or v_denom_qty !~ '^(0|[1-9][0-9]{0,5})$' then
      raise exception 'Invalid cash denomination count' using errcode='22023';
    end if;
    v_denom_total:=v_denom_total+v_denom_key::bigint*v_denom_qty::bigint;
  end loop;
  if v_denominations<>'{}'::jsonb and v_denom_total<>v_cash_counted_cents then
    raise exception 'Cash denomination total does not match counted cash' using errcode='22023';
  end if;

  v_reason:=left(coalesce(p_record->>'reason',''),2000);
  v_mode:=case when v_cash#>>'{settings,closureMode}'='daily' then 'daily' else 'service' end;

  -- The archive is preferred; completed-order snapshots are a fallback for
  -- older tables closed before the independent archive was introduced.
  with raw_transactions as (
    select tx.value as transaction,1 as source_priority,
      coalesce(tx.value->>'tableName','—') as table_name
    from jsonb_array_elements(case when jsonb_typeof(v_cash->'paymentArchive')='array'
      then v_cash->'paymentArchive' else '[]'::jsonb end) tx
    union all
    select tx.value,2,coalesce(completed.value->>'tableName','—')
    from jsonb_each(case when jsonb_typeof(v_payload->'employeePadSessionsByEmployee')='object'
      then v_payload->'employeePadSessionsByEmployee' else '{}'::jsonb end) owners
    cross join lateral jsonb_array_elements(case when jsonb_typeof(owners.value->'completedOrders')='array'
      then owners.value->'completedOrders' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
    union all
    select tx.value,3,coalesce(completed.value->>'tableName','—')
    from jsonb_array_elements(case when jsonb_typeof(v_payload#>'{employeePadSessions,completedOrders}')='array'
      then v_payload#>'{employeePadSessions,completedOrders}' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
  ), deduplicated as (
    select distinct on (transaction->>'id') transaction,table_name
    from raw_transactions
    where nullif(btrim(transaction->>'id'),'') is not null
    order by transaction->>'id',source_priority
  ), eligible as (
    select transaction,table_name,transaction->>'id' as id,
      transaction->>'method' as method,
      case when coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then
      v_fund_cents:=(v_cash#>>'{currentCycle,fundCents}')::bigint;
    else
      v_fund_cents:=0;
    end if;
  end if;
  if v_fund_cents>100000000000 then
    raise exception 'Cash fund amount is too large' using errcode='22023';
  end if;

  if p_record ? 'denominations' and jsonb_typeof(p_record->'denominations') is distinct from 'object' then
    raise exception 'Invalid cash denominations' using errcode='22023';
  end if;
  v_denominations:=case when jsonb_typeof(p_record->'denominations')='object' then p_record->'denominations' else '{}'::jsonb end;
  for v_denom_key,v_denom_qty in select key,value from jsonb_each_text(v_denominations) loop
    if v_denom_key not in ('50000','20000','10000','5000','2000','1000','500','200','100','50','20','10','5','2','1')
       or v_denom_qty !~ '^(0|[1-9][0-9]{0,5})$' then
      raise exception 'Invalid cash denomination count' using errcode='22023';
    end if;
    v_denom_total:=v_denom_total+v_denom_key::bigint*v_denom_qty::bigint;
  end loop;
  if v_denominations<>'{}'::jsonb and v_denom_total<>v_cash_counted_cents then
    raise exception 'Cash denomination total does not match counted cash' using errcode='22023';
  end if;

  v_reason:=left(coalesce(p_record->>'reason',''),2000);
  v_mode:=case when v_cash#>>'{settings,closureMode}'='daily' then 'daily' else 'service' end;

  -- The archive is preferred; completed-order snapshots are a fallback for
  -- older tables closed before the independent archive was introduced.
  with raw_transactions as (
    select tx.value as transaction,1 as source_priority,
      coalesce(tx.value->>'tableName','—') as table_name
    from jsonb_array_elements(case when jsonb_typeof(v_cash->'paymentArchive')='array'
      then v_cash->'paymentArchive' else '[]'::jsonb end) tx
    union all
    select tx.value,2,coalesce(completed.value->>'tableName','—')
    from jsonb_each(case when jsonb_typeof(v_payload->'employeePadSessionsByEmployee')='object'
      then v_payload->'employeePadSessionsByEmployee' else '{}'::jsonb end) owners
    cross join lateral jsonb_array_elements(case when jsonb_typeof(owners.value->'completedOrders')='array'
      then owners.value->'completedOrders' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
    union all
    select tx.value,3,coalesce(completed.value->>'tableName','—')
    from jsonb_array_elements(case when jsonb_typeof(v_payload#>'{employeePadSessions,completedOrders}')='array'
      then v_payload#>'{employeePadSessions,completedOrders}' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
  ), deduplicated as (
    select distinct on (transaction->>'id') transaction,table_name
    from raw_transactions
    where nullif(btrim(transaction->>'id'),'') is not null
    order by transaction->>'id',source_priority
  ), eligible as (
    select transaction,table_name,transaction->>'id' as id,
      transaction->>'method' as method,
      case when coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and pg_input_is_valid(transaction->>'createdAt','timestamptz')
      and (transaction->>'createdAt')::timestamptz >= v_started_at::timestamptz
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then
      v_fund_cents:=(v_cash#>>'{currentCycle,fundCents}')::bigint;
    else
      v_fund_cents:=0;
    end if;
  end if;
  if v_fund_cents>100000000000 then
    raise exception 'Cash fund amount is too large' using errcode='22023';
  end if;

  if p_record ? 'denominations' and jsonb_typeof(p_record->'denominations') is distinct from 'object' then
    raise exception 'Invalid cash denominations' using errcode='22023';
  end if;
  v_denominations:=case when jsonb_typeof(p_record->'denominations')='object' then p_record->'denominations' else '{}'::jsonb end;
  for v_denom_key,v_denom_qty in select key,value from jsonb_each_text(v_denominations) loop
    if v_denom_key not in ('50000','20000','10000','5000','2000','1000','500','200','100','50','20','10','5','2','1')
       or v_denom_qty !~ '^(0|[1-9][0-9]{0,5})$' then
      raise exception 'Invalid cash denomination count' using errcode='22023';
    end if;
    v_denom_total:=v_denom_total+v_denom_key::bigint*v_denom_qty::bigint;
  end loop;
  if v_denominations<>'{}'::jsonb and v_denom_total<>v_cash_counted_cents then
    raise exception 'Cash denomination total does not match counted cash' using errcode='22023';
  end if;

  v_reason:=left(coalesce(p_record->>'reason',''),2000);
  v_mode:=case when v_cash#>>'{settings,closureMode}'='daily' then 'daily' else 'service' end;

  -- The archive is preferred; completed-order snapshots are a fallback for
  -- older tables closed before the independent archive was introduced.
  with raw_transactions as (
    select tx.value as transaction,1 as source_priority,
      coalesce(tx.value->>'tableName','—') as table_name
    from jsonb_array_elements(case when jsonb_typeof(v_cash->'paymentArchive')='array'
      then v_cash->'paymentArchive' else '[]'::jsonb end) tx
    union all
    select tx.value,2,coalesce(completed.value->>'tableName','—')
    from jsonb_each(case when jsonb_typeof(v_payload->'employeePadSessionsByEmployee')='object'
      then v_payload->'employeePadSessionsByEmployee' else '{}'::jsonb end) owners
    cross join lateral jsonb_array_elements(case when jsonb_typeof(owners.value->'completedOrders')='array'
      then owners.value->'completedOrders' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
    union all
    select tx.value,3,coalesce(completed.value->>'tableName','—')
    from jsonb_array_elements(case when jsonb_typeof(v_payload#>'{employeePadSessions,completedOrders}')='array'
      then v_payload#>'{employeePadSessions,completedOrders}' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
  ), deduplicated as (
    select distinct on (transaction->>'id') transaction,table_name
    from raw_transactions
    where nullif(btrim(transaction->>'id'),'') is not null
    order by transaction->>'id',source_priority
  ), eligible as (
    select transaction,table_name,transaction->>'id' as id,
      transaction->>'method' as method,
      case when coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then
      v_fund_cents:=(v_cash#>>'{currentCycle,fundCents}')::bigint;
    else
      v_fund_cents:=0;
    end if;
  end if;
  if v_fund_cents>100000000000 then
    raise exception 'Cash fund amount is too large' using errcode='22023';
  end if;

  if p_record ? 'denominations' and jsonb_typeof(p_record->'denominations') is distinct from 'object' then
    raise exception 'Invalid cash denominations' using errcode='22023';
  end if;
  v_denominations:=case when jsonb_typeof(p_record->'denominations')='object' then p_record->'denominations' else '{}'::jsonb end;
  for v_denom_key,v_denom_qty in select key,value from jsonb_each_text(v_denominations) loop
    if v_denom_key not in ('50000','20000','10000','5000','2000','1000','500','200','100','50','20','10','5','2','1')
       or v_denom_qty !~ '^(0|[1-9][0-9]{0,5})$' then
      raise exception 'Invalid cash denomination count' using errcode='22023';
    end if;
    v_denom_total:=v_denom_total+v_denom_key::bigint*v_denom_qty::bigint;
  end loop;
  if v_denominations<>'{}'::jsonb and v_denom_total<>v_cash_counted_cents then
    raise exception 'Cash denomination total does not match counted cash' using errcode='22023';
  end if;

  v_reason:=left(coalesce(p_record->>'reason',''),2000);
  v_mode:=case when v_cash#>>'{settings,closureMode}'='daily' then 'daily' else 'service' end;

  -- The archive is preferred; completed-order snapshots are a fallback for
  -- older tables closed before the independent archive was introduced.
  with raw_transactions as (
    select tx.value as transaction,1 as source_priority,
      coalesce(tx.value->>'tableName','—') as table_name
    from jsonb_array_elements(case when jsonb_typeof(v_cash->'paymentArchive')='array'
      then v_cash->'paymentArchive' else '[]'::jsonb end) tx
    union all
    select tx.value,2,coalesce(completed.value->>'tableName','—')
    from jsonb_each(case when jsonb_typeof(v_payload->'employeePadSessionsByEmployee')='object'
      then v_payload->'employeePadSessionsByEmployee' else '{}'::jsonb end) owners
    cross join lateral jsonb_array_elements(case when jsonb_typeof(owners.value->'completedOrders')='array'
      then owners.value->'completedOrders' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
    union all
    select tx.value,3,coalesce(completed.value->>'tableName','—')
    from jsonb_array_elements(case when jsonb_typeof(v_payload#>'{employeePadSessions,completedOrders}')='array'
      then v_payload#>'{employeePadSessions,completedOrders}' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
  ), deduplicated as (
    select distinct on (transaction->>'id') transaction,table_name
    from raw_transactions
    where nullif(btrim(transaction->>'id'),'') is not null
    order by transaction->>'id',source_priority
  ), eligible as (
    select transaction,table_name,transaction->>'id' as id,
      transaction->>'method' as method,
      case when coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and pg_input_is_valid(transaction->>'createdAt','timestamptz')
      and (transaction->>'createdAt')::timestamptz >= v_started_at::timestamptz
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then
      v_fund_cents:=(v_cash#>>'{currentCycle,fundCents}')::bigint;
    else
      v_fund_cents:=0;
    end if;
  end if;
  if v_fund_cents>100000000000 then
    raise exception 'Cash fund amount is too large' using errcode='22023';
  end if;

  if p_record ? 'denominations' and jsonb_typeof(p_record->'denominations') is distinct from 'object' then
    raise exception 'Invalid cash denominations' using errcode='22023';
  end if;
  v_denominations:=case when jsonb_typeof(p_record->'denominations')='object' then p_record->'denominations' else '{}'::jsonb end;
  for v_denom_key,v_denom_qty in select key,value from jsonb_each_text(v_denominations) loop
    if v_denom_key not in ('50000','20000','10000','5000','2000','1000','500','200','100','50','20','10','5','2','1')
       or v_denom_qty !~ '^(0|[1-9][0-9]{0,5})$' then
      raise exception 'Invalid cash denomination count' using errcode='22023';
    end if;
    v_denom_total:=v_denom_total+v_denom_key::bigint*v_denom_qty::bigint;
  end loop;
  if v_denominations<>'{}'::jsonb and v_denom_total<>v_cash_counted_cents then
    raise exception 'Cash denomination total does not match counted cash' using errcode='22023';
  end if;

  v_reason:=left(coalesce(p_record->>'reason',''),2000);
  v_mode:=case when v_cash#>>'{settings,closureMode}'='daily' then 'daily' else 'service' end;

  -- The archive is preferred; completed-order snapshots are a fallback for
  -- older tables closed before the independent archive was introduced.
  with raw_transactions as (
    select tx.value as transaction,1 as source_priority,
      coalesce(tx.value->>'tableName','—') as table_name
    from jsonb_array_elements(case when jsonb_typeof(v_cash->'paymentArchive')='array'
      then v_cash->'paymentArchive' else '[]'::jsonb end) tx
    union all
    select tx.value,2,coalesce(completed.value->>'tableName','—')
    from jsonb_each(case when jsonb_typeof(v_payload->'employeePadSessionsByEmployee')='object'
      then v_payload->'employeePadSessionsByEmployee' else '{}'::jsonb end) owners
    cross join lateral jsonb_array_elements(case when jsonb_typeof(owners.value->'completedOrders')='array'
      then owners.value->'completedOrders' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
    union all
    select tx.value,3,coalesce(completed.value->>'tableName','—')
    from jsonb_array_elements(case when jsonb_typeof(v_payload#>'{employeePadSessions,completedOrders}')='array'
      then v_payload#>'{employeePadSessions,completedOrders}' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
  ), deduplicated as (
    select distinct on (transaction->>'id') transaction,table_name
    from raw_transactions
    where nullif(btrim(transaction->>'id'),'') is not null
    order by transaction->>'id',source_priority
  ), eligible as (
    select transaction,table_name,transaction->>'id' as id,
      transaction->>'method' as method,
      case when coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;

        then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and pg_input_is_valid(transaction->>'createdAt','timestamptz')
      and (transaction->>'createdAt')::timestamptz >= v_started_at::timestamptz
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then
      v_fund_cents:=(v_cash#>>'{currentCycle,fundCents}')::bigint;
    else
      v_fund_cents:=0;
    end if;
  end if;
  if v_fund_cents>100000000000 then
    raise exception 'Cash fund amount is too large' using errcode='22023';
  end if;

  if p_record ? 'denominations' and jsonb_typeof(p_record->'denominations') is distinct from 'object' then
    raise exception 'Invalid cash denominations' using errcode='22023';
  end if;
  v_denominations:=case when jsonb_typeof(p_record->'denominations')='object' then p_record->'denominations' else '{}'::jsonb end;
  for v_denom_key,v_denom_qty in select key,value from jsonb_each_text(v_denominations) loop
    if v_denom_key not in ('50000','20000','10000','5000','2000','1000','500','200','100','50','20','10','5','2','1')
       or v_denom_qty !~ '^(0|[1-9][0-9]{0,5})$' then
      raise exception 'Invalid cash denomination count' using errcode='22023';
    end if;
    v_denom_total:=v_denom_total+v_denom_key::bigint*v_denom_qty::bigint;
  end loop;
  if v_denominations<>'{}'::jsonb and v_denom_total<>v_cash_counted_cents then
    raise exception 'Cash denomination total does not match counted cash' using errcode='22023';
  end if;

  v_reason:=left(coalesce(p_record->>'reason',''),2000);
  v_mode:=case when v_cash#>>'{settings,closureMode}'='daily' then 'daily' else 'service' end;

  -- The archive is preferred; completed-order snapshots are a fallback for
  -- older tables closed before the independent archive was introduced.
  with raw_transactions as (
    select tx.value as transaction,1 as source_priority,
      coalesce(tx.value->>'tableName','—') as table_name
    from jsonb_array_elements(case when jsonb_typeof(v_cash->'paymentArchive')='array'
      then v_cash->'paymentArchive' else '[]'::jsonb end) tx
    union all
    select tx.value,2,coalesce(completed.value->>'tableName','—')
    from jsonb_each(case when jsonb_typeof(v_payload->'employeePadSessionsByEmployee')='object'
      then v_payload->'employeePadSessionsByEmployee' else '{}'::jsonb end) owners
    cross join lateral jsonb_array_elements(case when jsonb_typeof(owners.value->'completedOrders')='array'
      then owners.value->'completedOrders' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
    union all
    select tx.value,3,coalesce(completed.value->>'tableName','—')
    from jsonb_array_elements(case when jsonb_typeof(v_payload#>'{employeePadSessions,completedOrders}')='array'
      then v_payload#>'{employeePadSessions,completedOrders}' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
  ), deduplicated as (
    select distinct on (transaction->>'id') transaction,table_name
    from raw_transactions
    where nullif(btrim(transaction->>'id'),'') is not null
    order by transaction->>'id',source_priority
  ), eligible as (
    select transaction,table_name,transaction->>'id' as id,
      transaction->>'method' as method,
      case when coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then
      v_fund_cents:=(v_cash#>>'{currentCycle,fundCents}')::bigint;
    else
      v_fund_cents:=0;
    end if;
  end if;
  if v_fund_cents>100000000000 then
    raise exception 'Cash fund amount is too large' using errcode='22023';
  end if;

  if p_record ? 'denominations' and jsonb_typeof(p_record->'denominations') is distinct from 'object' then
    raise exception 'Invalid cash denominations' using errcode='22023';
  end if;
  v_denominations:=case when jsonb_typeof(p_record->'denominations')='object' then p_record->'denominations' else '{}'::jsonb end;
  for v_denom_key,v_denom_qty in select key,value from jsonb_each_text(v_denominations) loop
    if v_denom_key not in ('50000','20000','10000','5000','2000','1000','500','200','100','50','20','10','5','2','1')
       or v_denom_qty !~ '^(0|[1-9][0-9]{0,5})$' then
      raise exception 'Invalid cash denomination count' using errcode='22023';
    end if;
    v_denom_total:=v_denom_total+v_denom_key::bigint*v_denom_qty::bigint;
  end loop;
  if v_denominations<>'{}'::jsonb and v_denom_total<>v_cash_counted_cents then
    raise exception 'Cash denomination total does not match counted cash' using errcode='22023';
  end if;

  v_reason:=left(coalesce(p_record->>'reason',''),2000);
  v_mode:=case when v_cash#>>'{settings,closureMode}'='daily' then 'daily' else 'service' end;

  -- The archive is preferred; completed-order snapshots are a fallback for
  -- older tables closed before the independent archive was introduced.
  with raw_transactions as (
    select tx.value as transaction,1 as source_priority,
      coalesce(tx.value->>'tableName','—') as table_name
    from jsonb_array_elements(case when jsonb_typeof(v_cash->'paymentArchive')='array'
      then v_cash->'paymentArchive' else '[]'::jsonb end) tx
    union all
    select tx.value,2,coalesce(completed.value->>'tableName','—')
    from jsonb_each(case when jsonb_typeof(v_payload->'employeePadSessionsByEmployee')='object'
      then v_payload->'employeePadSessionsByEmployee' else '{}'::jsonb end) owners
    cross join lateral jsonb_array_elements(case when jsonb_typeof(owners.value->'completedOrders')='array'
      then owners.value->'completedOrders' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
    union all
    select tx.value,3,coalesce(completed.value->>'tableName','—')
    from jsonb_array_elements(case when jsonb_typeof(v_payload#>'{employeePadSessions,completedOrders}')='array'
      then v_payload#>'{employeePadSessions,completedOrders}' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
  ), deduplicated as (
    select distinct on (transaction->>'id') transaction,table_name
    from raw_transactions
    where nullif(btrim(transaction->>'id'),'') is not null
    order by transaction->>'id',source_priority
  ), eligible as (
    select transaction,table_name,transaction->>'id' as id,
      transaction->>'method' as method,
      case when coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and pg_input_is_valid(transaction->>'createdAt','timestamptz')
      and (transaction->>'createdAt')::timestamptz >= v_started_at::timestamptz
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then
      v_fund_cents:=(v_cash#>>'{currentCycle,fundCents}')::bigint;
    else
      v_fund_cents:=0;
    end if;
  end if;
  if v_fund_cents>100000000000 then
    raise exception 'Cash fund amount is too large' using errcode='22023';
  end if;

  if p_record ? 'denominations' and jsonb_typeof(p_record->'denominations') is distinct from 'object' then
    raise exception 'Invalid cash denominations' using errcode='22023';
  end if;
  v_denominations:=case when jsonb_typeof(p_record->'denominations')='object' then p_record->'denominations' else '{}'::jsonb end;
  for v_denom_key,v_denom_qty in select key,value from jsonb_each_text(v_denominations) loop
    if v_denom_key not in ('50000','20000','10000','5000','2000','1000','500','200','100','50','20','10','5','2','1')
       or v_denom_qty !~ '^(0|[1-9][0-9]{0,5})$' then
      raise exception 'Invalid cash denomination count' using errcode='22023';
    end if;
    v_denom_total:=v_denom_total+v_denom_key::bigint*v_denom_qty::bigint;
  end loop;
  if v_denominations<>'{}'::jsonb and v_denom_total<>v_cash_counted_cents then
    raise exception 'Cash denomination total does not match counted cash' using errcode='22023';
  end if;

  v_reason:=left(coalesce(p_record->>'reason',''),2000);
  v_mode:=case when v_cash#>>'{settings,closureMode}'='daily' then 'daily' else 'service' end;

  -- The archive is preferred; completed-order snapshots are a fallback for
  -- older tables closed before the independent archive was introduced.
  with raw_transactions as (
    select tx.value as transaction,1 as source_priority,
      coalesce(tx.value->>'tableName','—') as table_name
    from jsonb_array_elements(case when jsonb_typeof(v_cash->'paymentArchive')='array'
      then v_cash->'paymentArchive' else '[]'::jsonb end) tx
    union all
    select tx.value,2,coalesce(completed.value->>'tableName','—')
    from jsonb_each(case when jsonb_typeof(v_payload->'employeePadSessionsByEmployee')='object'
      then v_payload->'employeePadSessionsByEmployee' else '{}'::jsonb end) owners
    cross join lateral jsonb_array_elements(case when jsonb_typeof(owners.value->'completedOrders')='array'
      then owners.value->'completedOrders' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
    union all
    select tx.value,3,coalesce(completed.value->>'tableName','—')
    from jsonb_array_elements(case when jsonb_typeof(v_payload#>'{employeePadSessions,completedOrders}')='array'
      then v_payload#>'{employeePadSessions,completedOrders}' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
  ), deduplicated as (
    select distinct on (transaction->>'id') transaction,table_name
    from raw_transactions
    where nullif(btrim(transaction->>'id'),'') is not null
    order by transaction->>'id',source_priority
  ), eligible as (
    select transaction,table_name,transaction->>'id' as id,
      transaction->>'method' as method,
      case when coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;

        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and pg_input_is_valid(transaction->>'createdAt','timestamptz')
      and (transaction->>'createdAt')::timestamptz >= v_started_at::timestamptz
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then
      v_fund_cents:=(v_cash#>>'{currentCycle,fundCents}')::bigint;
    else
      v_fund_cents:=0;
    end if;
  end if;
  if v_fund_cents>100000000000 then
    raise exception 'Cash fund amount is too large' using errcode='22023';
  end if;

  if p_record ? 'denominations' and jsonb_typeof(p_record->'denominations') is distinct from 'object' then
    raise exception 'Invalid cash denominations' using errcode='22023';
  end if;
  v_denominations:=case when jsonb_typeof(p_record->'denominations')='object' then p_record->'denominations' else '{}'::jsonb end;
  for v_denom_key,v_denom_qty in select key,value from jsonb_each_text(v_denominations) loop
    if v_denom_key not in ('50000','20000','10000','5000','2000','1000','500','200','100','50','20','10','5','2','1')
       or v_denom_qty !~ '^(0|[1-9][0-9]{0,5})$' then
      raise exception 'Invalid cash denomination count' using errcode='22023';
    end if;
    v_denom_total:=v_denom_total+v_denom_key::bigint*v_denom_qty::bigint;
  end loop;
  if v_denominations<>'{}'::jsonb and v_denom_total<>v_cash_counted_cents then
    raise exception 'Cash denomination total does not match counted cash' using errcode='22023';
  end if;

  v_reason:=left(coalesce(p_record->>'reason',''),2000);
  v_mode:=case when v_cash#>>'{settings,closureMode}'='daily' then 'daily' else 'service' end;

  -- The archive is preferred; completed-order snapshots are a fallback for
  -- older tables closed before the independent archive was introduced.
  with raw_transactions as (
    select tx.value as transaction,1 as source_priority,
      coalesce(tx.value->>'tableName','—') as table_name
    from jsonb_array_elements(case when jsonb_typeof(v_cash->'paymentArchive')='array'
      then v_cash->'paymentArchive' else '[]'::jsonb end) tx
    union all
    select tx.value,2,coalesce(completed.value->>'tableName','—')
    from jsonb_each(case when jsonb_typeof(v_payload->'employeePadSessionsByEmployee')='object'
      then v_payload->'employeePadSessionsByEmployee' else '{}'::jsonb end) owners
    cross join lateral jsonb_array_elements(case when jsonb_typeof(owners.value->'completedOrders')='array'
      then owners.value->'completedOrders' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
    union all
    select tx.value,3,coalesce(completed.value->>'tableName','—')
    from jsonb_array_elements(case when jsonb_typeof(v_payload#>'{employeePadSessions,completedOrders}')='array'
      then v_payload#>'{employeePadSessions,completedOrders}' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
  ), deduplicated as (
    select distinct on (transaction->>'id') transaction,table_name
    from raw_transactions
    where nullif(btrim(transaction->>'id'),'') is not null
    order by transaction->>'id',source_priority
  ), eligible as (
    select transaction,table_name,transaction->>'id' as id,
      transaction->>'method' as method,
      case when coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then
      v_fund_cents:=(v_cash#>>'{currentCycle,fundCents}')::bigint;
    else
      v_fund_cents:=0;
    end if;
  end if;
  if v_fund_cents>100000000000 then
    raise exception 'Cash fund amount is too large' using errcode='22023';
  end if;

  if p_record ? 'denominations' and jsonb_typeof(p_record->'denominations') is distinct from 'object' then
    raise exception 'Invalid cash denominations' using errcode='22023';
  end if;
  v_denominations:=case when jsonb_typeof(p_record->'denominations')='object' then p_record->'denominations' else '{}'::jsonb end;
  for v_denom_key,v_denom_qty in select key,value from jsonb_each_text(v_denominations) loop
    if v_denom_key not in ('50000','20000','10000','5000','2000','1000','500','200','100','50','20','10','5','2','1')
       or v_denom_qty !~ '^(0|[1-9][0-9]{0,5})$' then
      raise exception 'Invalid cash denomination count' using errcode='22023';
    end if;
    v_denom_total:=v_denom_total+v_denom_key::bigint*v_denom_qty::bigint;
  end loop;
  if v_denominations<>'{}'::jsonb and v_denom_total<>v_cash_counted_cents then
    raise exception 'Cash denomination total does not match counted cash' using errcode='22023';
  end if;

  v_reason:=left(coalesce(p_record->>'reason',''),2000);
  v_mode:=case when v_cash#>>'{settings,closureMode}'='daily' then 'daily' else 'service' end;

  -- The archive is preferred; completed-order snapshots are a fallback for
  -- older tables closed before the independent archive was introduced.
  with raw_transactions as (
    select tx.value as transaction,1 as source_priority,
      coalesce(tx.value->>'tableName','—') as table_name
    from jsonb_array_elements(case when jsonb_typeof(v_cash->'paymentArchive')='array'
      then v_cash->'paymentArchive' else '[]'::jsonb end) tx
    union all
    select tx.value,2,coalesce(completed.value->>'tableName','—')
    from jsonb_each(case when jsonb_typeof(v_payload->'employeePadSessionsByEmployee')='object'
      then v_payload->'employeePadSessionsByEmployee' else '{}'::jsonb end) owners
    cross join lateral jsonb_array_elements(case when jsonb_typeof(owners.value->'completedOrders')='array'
      then owners.value->'completedOrders' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
    union all
    select tx.value,3,coalesce(completed.value->>'tableName','—')
    from jsonb_array_elements(case when jsonb_typeof(v_payload#>'{employeePadSessions,completedOrders}')='array'
      then v_payload#>'{employeePadSessions,completedOrders}' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
  ), deduplicated as (
    select distinct on (transaction->>'id') transaction,table_name
    from raw_transactions
    where nullif(btrim(transaction->>'id'),'') is not null
    order by transaction->>'id',source_priority
  ), eligible as (
    select transaction,table_name,transaction->>'id' as id,
      transaction->>'method' as method,
      case when coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and pg_input_is_valid(transaction->>'createdAt','timestamptz')
      and (transaction->>'createdAt')::timestamptz >= v_started_at::timestamptz
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then
      v_fund_cents:=(v_cash#>>'{currentCycle,fundCents}')::bigint;
    else
      v_fund_cents:=0;
    end if;
  end if;
  if v_fund_cents>100000000000 then
    raise exception 'Cash fund amount is too large' using errcode='22023';
  end if;

  if p_record ? 'denominations' and jsonb_typeof(p_record->'denominations') is distinct from 'object' then
    raise exception 'Invalid cash denominations' using errcode='22023';
  end if;
  v_denominations:=case when jsonb_typeof(p_record->'denominations')='object' then p_record->'denominations' else '{}'::jsonb end;
  for v_denom_key,v_denom_qty in select key,value from jsonb_each_text(v_denominations) loop
    if v_denom_key not in ('50000','20000','10000','5000','2000','1000','500','200','100','50','20','10','5','2','1')
       or v_denom_qty !~ '^(0|[1-9][0-9]{0,5})$' then
      raise exception 'Invalid cash denomination count' using errcode='22023';
    end if;
    v_denom_total:=v_denom_total+v_denom_key::bigint*v_denom_qty::bigint;
  end loop;
  if v_denominations<>'{}'::jsonb and v_denom_total<>v_cash_counted_cents then
    raise exception 'Cash denomination total does not match counted cash' using errcode='22023';
  end if;

  v_reason:=left(coalesce(p_record->>'reason',''),2000);
  v_mode:=case when v_cash#>>'{settings,closureMode}'='daily' then 'daily' else 'service' end;

  -- The archive is preferred; completed-order snapshots are a fallback for
  -- older tables closed before the independent archive was introduced.
  with raw_transactions as (
    select tx.value as transaction,1 as source_priority,
      coalesce(tx.value->>'tableName','—') as table_name
    from jsonb_array_elements(case when jsonb_typeof(v_cash->'paymentArchive')='array'
      then v_cash->'paymentArchive' else '[]'::jsonb end) tx
    union all
    select tx.value,2,coalesce(completed.value->>'tableName','—')
    from jsonb_each(case when jsonb_typeof(v_payload->'employeePadSessionsByEmployee')='object'
      then v_payload->'employeePadSessionsByEmployee' else '{}'::jsonb end) owners
    cross join lateral jsonb_array_elements(case when jsonb_typeof(owners.value->'completedOrders')='array'
      then owners.value->'completedOrders' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
    union all
    select tx.value,3,coalesce(completed.value->>'tableName','—')
    from jsonb_array_elements(case when jsonb_typeof(v_payload#>'{employeePadSessions,completedOrders}')='array'
      then v_payload#>'{employeePadSessions,completedOrders}' else '[]'::jsonb end) completed
    cross join lateral jsonb_array_elements(case when jsonb_typeof(completed.value#>'{paymentData,transactions}')='array'
      then completed.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
  ), deduplicated as (
    select distinct on (transaction->>'id') transaction,table_name
    from raw_transactions
    where nullif(btrim(transaction->>'id'),'') is not null
    order by transaction->>'id',source_priority
  ), eligible as (
    select transaction,table_name,transaction->>'id' as id,
      transaction->>'method' as method,
      case when coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
 then (transaction->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(transaction->>'tipCents','') ~ '^(0|[1-9][0-9]{0,11})$'
        then (transaction->>'tipCents')::bigint else 0 end as tip_cents,
      transaction->>'createdAt' as created_at
    from deduplicated
    where nullif(btrim(transaction->>'voidedAt'),'') is null
      and transaction->>'createdAt' >= v_started_at
      and transaction->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      and transaction->>'method' in ('card','cash','check','ancv','meal_ticket','meal_card','other','holiday_check','restaurant_check')
      and coalesce(transaction->>'amountCents','') ~ '^(0|[1-9][0-9]{0,11})$'
  )
  select coalesce(sum(amount_cents),0),
    coalesce(sum(amount_cents) filter (where method='cash'),0),
    coalesce(sum(tip_cents) filter (where method='card'),0),
    count(*)::integer,
    coalesce((select jsonb_object_agg(method,amount_total)
      from (select method,sum(amount_cents) as amount_total from eligible group by method) method_totals),'{}'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at,id),'[]'::jsonb)
  into v_revenue_cents,v_cash_received_cents,v_tips_cents,v_transaction_count,v_payments,v_transactions
  from eligible;

  v_variance_cents:=v_cash_counted_cents-(v_fund_cents+v_cash_received_cents);
  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',case when v_mode='daily' then 'Journée du ' else 'Service du ' end
      ||to_char(v_started_at::timestamptz at time zone 'Europe/Paris','DD/MM/YYYY'),
    'mode',v_mode,
    'startedAt',v_started_at,
    'closedAt',v_now,
    'closedBy','Administration',
    'closedByUserId',(select auth.uid())::text,
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_received_cents,
    'cashExpectedCents',v_fund_cents+v_cash_received_cents,
    'cashCountedCents',v_cash_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_variance_cents,
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
