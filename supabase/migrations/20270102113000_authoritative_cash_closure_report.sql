-- Build the archived cash report from server-held payment records, not client totals.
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
  v_started_at timestamptz;
  v_closed_at timestamptz := clock_timestamp();
  v_open_count integer := 0;
  v_fund_cents bigint;
  v_counted_cents bigint := 0;
  v_revenue_cents bigint := 0;
  v_cash_cents bigint := 0;
  v_tips_cents bigint := 0;
  v_transaction_count integer := 0;
  v_payments jsonb := '{}'::jsonb;
  v_transactions jsonb := '[]'::jsonb;
  v_denominations jsonb;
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
     or p_record->>'cycleId' is distinct from p_cycle_id
     or jsonb_typeof(p_record->'denominations') is distinct from 'object'
     or coalesce(p_record->>'fundCents','') !~ '^[0-9]{1,12}$'
     or length(coalesce(p_record->>'reason','')) > 1000 then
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
  v_started_at:=nullif(v_cash#>>'{currentCycle,startedAt}','')::timestamptz;
  if v_started_at is null then
    raise exception 'Cash cycle start is invalid' using errcode='22023';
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

  -- Archive is preferred; completed-table snapshots are included for legacy records.
  with candidates as (
    select item.value as tx, coalesce(item.value->>'tableName','—') as table_name, 0 as priority
    from jsonb_array_elements(case when jsonb_typeof(v_cash->'paymentArchive')='array'
      then v_cash->'paymentArchive' else '[]'::jsonb end) item
    union all
    select tx.value, coalesce(tx.value->>'tableName',session.value->>'tableName','—'), 1
    from jsonb_each(case when jsonb_typeof(v_payload->'employeePadSessionsByEmployee')='object'
      then v_payload->'employeePadSessionsByEmployee' else '{}'::jsonb end) owner
    cross join lateral jsonb_array_elements(case when jsonb_typeof(owner.value->'completedOrders')='array'
      then owner.value->'completedOrders' else '[]'::jsonb end) session
    cross join lateral jsonb_array_elements(case when jsonb_typeof(session.value#>'{paymentData,transactions}')='array'
      then session.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
    union all
    select tx.value, coalesce(tx.value->>'tableName',session.value->>'tableName','—'), 1
    from jsonb_array_elements(case when jsonb_typeof(v_payload#>'{employeePadSessions,completedOrders}')='array'
      then v_payload#>'{employeePadSessions,completedOrders}' else '[]'::jsonb end) session
    cross join lateral jsonb_array_elements(case when jsonb_typeof(session.value#>'{paymentData,transactions}')='array'
      then session.value#>'{paymentData,transactions}' else '[]'::jsonb end) tx
  ), normalized as (
    select tx->>'id' as id,
      coalesce(nullif(tx->>'method',''),'other') as method,
      case when coalesce(tx->>'amountCents','') ~ '^[0-9]{1,12}$' then (tx->>'amountCents')::bigint else 0 end as amount_cents,
      case when coalesce(tx->>'tipCents','') ~ '^[0-9]{1,12}$' then (tx->>'tipCents')::bigint else 0 end as tip_cents,
      tx->>'createdAt' as created_at,
      table_name, priority
    from candidates
    where nullif(tx->>'id','') is not null
      and coalesce(tx->>'voidedAt','')=''
      and case when coalesce(tx->>'createdAt','') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
        then (tx->>'createdAt')::timestamptz else null end between v_started_at and v_closed_at
  ), deduplicated as (
    select distinct on (id) id,method,amount_cents,tip_cents,created_at,table_name
    from normalized
    order by id,priority
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'method',method,'amountCents',amount_cents,'tipCents',tip_cents,
      'createdAt',created_at,'tableName',table_name
    ) order by created_at),'[]'::jsonb)
  into v_transactions from deduplicated;

  select coalesce(sum((item->>'amountCents')::bigint),0),
         coalesce(sum(case when item->>'method'='cash' then (item->>'amountCents')::bigint else 0 end),0),
         coalesce(sum(case when item->>'method'='card' then (item->>'tipCents')::bigint else 0 end),0),
         count(*)::integer
  into v_revenue_cents,v_cash_cents,v_tips_cents,v_transaction_count
  from jsonb_array_elements(v_transactions) item;

  select coalesce(jsonb_object_agg(method,total),'{}'::jsonb)
  into v_payments
  from (
    select item->>'method' as method,sum((item->>'amountCents')::bigint) as total
    from jsonb_array_elements(v_transactions) item
    group by item->>'method'
  ) totals;

  v_denominations:=p_record->'denominations';
  if exists (
    select 1 from jsonb_each_text(v_denominations) denomination
    where denomination.key !~ '^(1|2|5|10|20|50|100|200|500|1000|2000|5000|10000|20000|50000)$'
       or denomination.value !~ '^[0-9]{1,6}$'
  ) then
    raise exception 'Invalid cash denominations' using errcode='22023';
  end if;
  select coalesce(sum(key::bigint * value::bigint),0)
  into v_counted_cents from jsonb_each_text(v_denominations);
  if v_counted_cents > 100000000000 then
    raise exception 'Cash count is too large' using errcode='22023';
  end if;
  v_fund_cents:=(p_record->>'fundCents')::bigint;
  v_reason:=left(coalesce(p_record->>'reason',''),1000);

  v_record:=jsonb_build_object(
    'id',p_record->>'id',
    'cycleId',p_cycle_id,
    'periodLabel',left(coalesce(p_record->>'periodLabel','Clôture de caisse'),120),
    'mode',case when v_cash#>>'{settings,closureMode}' in ('daily','service')
      then v_cash#>>'{settings,closureMode}' else 'service' end,
    'startedAt',v_started_at,
    'closedAt',v_closed_at,
    'closedBy','Administration',
    'fundCents',v_fund_cents,
    'revenueCents',v_revenue_cents,
    'tipsCardCents',v_tips_cents,
    'payments',v_payments,
    'cashReceivedCents',v_cash_cents,
    'cashExpectedCents',v_fund_cents+v_cash_cents,
    'cashCountedCents',v_counted_cents,
    'denominations',v_denominations,
    'varianceCents',v_counted_cents-(v_fund_cents+v_cash_cents),
    'reason',v_reason,
    'transactionCount',v_transaction_count,
    'transactions',v_transactions
  );

  v_closings:=v_closings||jsonb_build_array(v_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_closed_at
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',v_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
