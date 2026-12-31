-- Revalidate PAD identity and access before returning an idempotent dismissal replay.
-- This prevents a revoked employee session from receiving a successful replay response.
-- Atomically dismiss an employee PAD table, cancel its tickets and restore stock.
-- Additive migration; it is not applied by this change.
create table if not exists public.atlas_employee_table_dismissals (
  restaurant_id uuid not null,
  session_id text not null,
  owner_invite_id text not null,
  actor_invite_id text not null,
  created_at timestamptz not null default now(),
  primary key (restaurant_id, session_id)
);
alter table public.atlas_employee_table_dismissals enable row level security;
revoke all on public.atlas_employee_table_dismissals from public, anon, authenticated, service_role;

create or replace function public.atlas_dismiss_employee_table(
  p_restaurant_id uuid,
  p_actor_invite_id text,
  p_owner_invite_id text,
  p_session_id text,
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
  v_order_ids text[];
  v_now text := to_char(clock_timestamp() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  v_stock jsonb := jsonb_build_object('ok',true,'applied_movement_ids','[]'::jsonb);
  v_entries jsonb;
  v_expected_returns jsonb := '{}'::jsonb;
  v_submitted_returns jsonb := '{}'::jsonb;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'Service role required' using errcode='42501';
  end if;
  if p_restaurant_id is null
     or p_actor_invite_id !~ '^[A-Za-z0-9_-]{6,80}$'
     or p_session_id !~ '^session-[A-Za-z0-9_-]{4,100}$'
     or (coalesce(p_owner_invite_id,'')<>'' and p_owner_invite_id<>'atlas-manager' and p_owner_invite_id !~ '^[A-Za-z0-9_-]{6,80}$')
     or jsonb_typeof(p_movements) is distinct from 'array'
     or jsonb_array_length(p_movements)>200 then
    raise exception 'Invalid employee table dismissal request' using errcode='22023';
  end if;

  select * into v_state from public.restaurant_app_state
  where restaurant_id=p_restaurant_id for update;
  if not found then raise exception 'Restaurant state not found' using errcode='P0002'; end if;

  v_payload:=coalesce(v_state.payload,'{}'::jsonb);
  if coalesce(v_payload#>>array['employeeInvitations',p_actor_invite_id,'accessEnabled'],'true')='false'
     or (v_payload#>array['employeeInvitations',p_actor_invite_id]) is null then
    raise exception 'Employee access disabled or invitation not found' using errcode='42501';
  end if;

  if exists(select 1 from public.atlas_employee_table_dismissals
    where restaurant_id=p_restaurant_id and session_id=p_session_id) then
    return jsonb_build_object('ok',true,'sessionId',p_session_id,'replayed',true,'revision',v_state.revision);
  end if;

  v_sessions:=case when jsonb_typeof(v_payload->'employeePadSessionsByEmployee')='object'
    then v_payload->'employeePadSessionsByEmployee' else '{}'::jsonb end;
  v_owner_id:=nullif(p_owner_invite_id,'');
  if v_owner_id is not null and jsonb_typeof(v_sessions->v_owner_id)='object' then
    v_owner_session:=v_sessions->v_owner_id;
    v_tables:=case when jsonb_typeof(v_owner_session->'activeTables')='array'
      then v_owner_session->'activeTables' else '[]'::jsonb end;
    select ordinality::integer-1 into v_table_index
    from jsonb_array_elements(v_tables) with ordinality
    where value->>'id'=p_session_id limit 1;
    v_table_index:=coalesce(v_table_index,-1);
  end if;
  if v_table_index<0 then
    v_owner_id:=null;
    for v_owner_id,v_owner_session in select key,value from jsonb_each(v_sessions)
    loop
      v_table_index:=-1;
      v_tables:=case when jsonb_typeof(v_owner_session->'activeTables')='array'
        then v_owner_session->'activeTables' else '[]'::jsonb end;
      select ordinality::integer-1 into v_table_index
      from jsonb_array_elements(v_tables) with ordinality
      where value->>'id'=p_session_id limit 1;
      v_table_index:=coalesce(v_table_index,-1);
      if v_table_index>=0 then exit; end if;
    end loop;
  end if;
  if v_owner_id is null or v_table_index<0 then
    raise exception 'Employee table not found' using errcode='P0002';
  end if;

  v_table:=v_tables->v_table_index;

  -- Draft deductions have no server-side stock-ledger proof yet. Refuse to
  -- dismiss such a table rather than trusting client-supplied quantities.
  if exists(
    select 1 from jsonb_array_elements(coalesce(v_table->'items','[]'::jsonb)) draft
    where coalesce((draft->>'stockDeducted')::boolean,false)
       or (draft->>'type'='menu'
         and jsonb_array_length(coalesce(draft->'menuSelections','[]'::jsonb))>0
         and coalesce((draft->>'menuStockLedgerVersion')::integer,0)<>1)
  ) then
    raise exception 'Table contains draft stock deductions without a server ledger proof; send or resolve these items before dismissal'
      using errcode='23514';
  end if;

  -- The only accepted returns are the exact inverse of stock deductions
  -- previously committed for this table's active sent orders.
  -- The table's sentOrders array is a client-synchronized snapshot and can
  -- be stale or tampered with. Only orders atomically committed for this
  -- immutable session ID are eligible for stock return.
  select coalesce(array_agg(value->>'id'),'{}'::text[]) into v_order_ids
  from jsonb_array_elements(coalesce(v_payload->'serviceOrders','[]'::jsonb))
  where value->>'source'='employee-pad'
    and value->>'employeeSessionId'=p_session_id
    and coalesce(value->>'id','')<>''
    and coalesce(value->>'cancelledAt','')=''
    and coalesce(value->>'stockReturnedAt','')='';

  select coalesce(jsonb_object_agg(product_id,quantity),'{}'::jsonb)
  into v_expected_returns
  from (
    select product_id,sum(-quantity_change) as quantity
    from public.atlas_stock_movement_ledger
    where restaurant_id=p_restaurant_id
      and metadata->>'orderId'=any(v_order_ids)
      and quantity_change<0
      and reason='order'
    group by product_id
  ) expected;

  select coalesce(jsonb_object_agg(product_id,quantity),'{}'::jsonb)
  into v_submitted_returns
  from (
    select value->>'productId' as product_id,sum((value->>'quantityChange')::numeric) as quantity
    from jsonb_array_elements(p_movements)
    group by value->>'productId'
  ) submitted;

  if v_submitted_returns is distinct from v_expected_returns then
    raise exception 'Dismissal stock returns do not match committed stock deductions'
      using errcode='23514';
  end if;

  if exists(select 1 from jsonb_array_elements(coalesce(v_table#>'{paymentData,transactions}','[]'::jsonb)) tx
    where coalesce(tx.value->>'voidedAt','')='') then
    raise exception 'Table has active payments' using errcode='23514';
  end if;

  if jsonb_array_length(p_movements)>0 then
    if exists(select 1 from jsonb_array_elements(p_movements) m
      where coalesce((m->>'quantityChange')::numeric,0)<=0) then
      raise exception 'Dismissal stock movements must be positive' using errcode='22023';
    end if;
    v_stock:=public.atlas_apply_stock_movements(p_restaurant_id,p_movements);
    select payload into v_payload from public.restaurant_app_state where restaurant_id=p_restaurant_id;
    v_sessions:=case when jsonb_typeof(v_payload->'employeePadSessionsByEmployee')='object'
      then v_payload->'employeePadSessionsByEmployee' else '{}'::jsonb end;
    v_owner_session:=v_sessions->v_owner_id;
    v_tables:=v_owner_session->'activeTables';
    select value into v_table from jsonb_array_elements(v_tables) with ordinality
    where ordinality=v_table_index+1;
  end if;

  select coalesce(array_agg(value->>'id'),'{}'::text[]) into v_order_ids
  from jsonb_array_elements(coalesce(v_payload->'serviceOrders','[]'::jsonb))
  where value->>'source'='employee-pad'
    and value->>'employeeSessionId'=p_session_id
    and coalesce(value->>'id','')<>'';

  v_payload:=jsonb_set(v_payload,'{serviceOrders}',(
    select coalesce(jsonb_agg(case
      when value->>'id'=any(v_order_ids) and coalesce(value->>'cancelledAt','')='' and coalesce(value->>'stockReturnedAt','')=''
      then value||jsonb_build_object('closed',true,'cancelled',true,'cancelledAt',v_now,'stockReturnedAt',v_now,'updatedAt',v_now)
      else value end),'[]'::jsonb)
    from jsonb_array_elements(coalesce(v_payload->'serviceOrders','[]'::jsonb))
  ),true);

  v_tables:=(select coalesce(jsonb_agg(value order by ordinality),'[]'::jsonb)
    from jsonb_array_elements(v_tables) with ordinality where ordinality<>v_table_index+1);
  v_owner_session:=jsonb_set(v_owner_session,'{activeTables}',v_tables,true);
  v_owner_session:=jsonb_set(v_owner_session,'{updatedAt}',to_jsonb(v_now),true);
  v_sessions:=jsonb_set(v_sessions,array[v_owner_id],v_owner_session,true);
  v_payload:=jsonb_set(v_payload,'{employeePadSessionsByEmployee}',v_sessions,true);
  v_entries:=(select coalesce(jsonb_agg(value),'[]'::jsonb) from jsonb_each(v_sessions));
  v_payload:=jsonb_set(v_payload,'{employeePadSessions}',jsonb_build_object(
    'employee',case when jsonb_array_length(v_entries)=1 then v_entries->0->'employee' else 'null'::jsonb end,
    'activeTables',(select coalesce(jsonb_agg(t.value),'[]'::jsonb) from jsonb_array_elements(v_entries) e cross join lateral jsonb_array_elements(coalesce(e->'activeTables','[]'::jsonb)) t(value)),
    'completedOrders',(select coalesce(jsonb_agg(t.value),'[]'::jsonb) from jsonb_array_elements(v_entries) e cross join lateral jsonb_array_elements(coalesce(e->'completedOrders','[]'::jsonb)) t(value)),
    'updatedAt',v_now
  ),true);
  if v_table->>'floorTableId' is not null and v_table->>'floorTableId'<>''
     and jsonb_typeof(v_payload->'floorPlanTableStates')='object' then
    v_payload:=jsonb_set(v_payload,'{floorPlanTableStates}',jsonb_set(v_payload->'floorPlanTableStates',array[v_table->>'floorTableId'],'false'::jsonb,true),true);
  end if;
  if jsonb_typeof(v_payload->'activeTableLocks')='object' then
    v_payload:=jsonb_set(v_payload,'{activeTableLocks}',(
      select coalesce(jsonb_object_agg(key,value),'{}'::jsonb) from jsonb_each(v_payload->'activeTableLocks')
      where not (value->>'ownerInviteId'=v_owner_id and value->>'sessionId'=p_session_id)
    ),true);
  end if;

  insert into public.atlas_employee_table_dismissals(restaurant_id,session_id,owner_invite_id,actor_invite_id)
  values(p_restaurant_id,p_session_id,v_owner_id,p_actor_invite_id);

  -- Keep a bounded tombstone so a stale PAD save cannot resurrect a
  -- table after this atomic dismissal has removed it from activeTables.
  v_payload:=jsonb_set(v_payload,'{employeeDismissedTableSessions}',(
    select coalesce(jsonb_agg(value order by ordinality desc),'[]'::jsonb)
    from (
      select value,ordinality
      from jsonb_array_elements(coalesce(v_payload->'employeeDismissedTableSessions','[]'::jsonb)) with ordinality
      where value<>to_jsonb(p_session_id)
      order by ordinality desc
      limit 499
    ) recent
  ) || jsonb_build_array(to_jsonb(p_session_id)),true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=clock_timestamp()
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'sessionId',p_session_id,'ownerInviteId',v_owner_id,
    'revision',v_state.revision+case when jsonb_array_length(p_movements)>0 then 2 else 1 end,
    'replayed',false,'stock',v_stock);
end;
$$;

revoke all on function public.atlas_dismiss_employee_table(uuid,text,text,text,jsonb) from public,anon,authenticated;
grant execute on function public.atlas_dismiss_employee_table(uuid,text,text,text,jsonb) to service_role;
