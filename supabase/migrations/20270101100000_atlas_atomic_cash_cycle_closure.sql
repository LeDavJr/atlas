-- Atomically close a cash cycle once, even when two Admin devices confirm concurrently.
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
  v_open_count integer := 0;
  v_now timestamptz := clock_timestamp();
begin
  if (select auth.uid()) is null then
    raise exception 'Authentication required' using errcode='42501';
  end if;
  if p_restaurant_id is null or nullif(btrim(coalesce(p_cycle_id,'')),'') is null
     or jsonb_typeof(p_record) is distinct from 'object'
     or nullif(btrim(coalesce(p_record->>'id','')),'') is null
     or p_record->>'cycleId' is distinct from p_cycle_id
     or nullif(btrim(coalesce(p_record->>'closedAt','')),'') is null then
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

  v_closings:=v_closings||jsonb_build_array(p_record);
  v_cash:=v_cash||jsonb_build_object('currentCycle',null,'closings',v_closings);
  v_payload:=jsonb_set(v_payload,'{cashRegister}',v_cash,true);

  update public.restaurant_app_state
  set payload=v_payload,revision=revision+1,updated_at=v_now
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object('ok',true,'closed',true,'alreadyClosed',false,
    'record',p_record,'payload',v_payload,'revision',v_state.revision+1);
end;
$$;

revoke all on function public.atlas_close_cash_cycle(uuid,text,jsonb) from public,anon;
grant execute on function public.atlas_close_cash_cycle(uuid,text,jsonb) to authenticated;
