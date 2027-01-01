begin;
select set_config('request.jwt.claim.sub','90000000-0000-0000-0000-000000000009',true);
select set_config('request.jwt.claim.test_manager','true',true);
select set_config('request.jwt.claim.role','authenticated',true);

insert into public.restaurant_app_state(restaurant_id,payload,revision,updated_at)
values ('90000000-0000-0000-0000-000000000009',
'{"cashRegister":{"settings":{"closureMode":"service"},"currentCycle":{"id":"cycle-atomic-1","status":"open","startedAt":"2027-01-01T10:00:00Z","fundCents":15000},"closings":[]},"employeePadSessionsByEmployee":{"owner_123456":{"activeTables":[]}},"employeePadSessions":{"activeTables":[]}}'::jsonb,7,now());

select public.atlas_close_cash_cycle(
 '90000000-0000-0000-0000-000000000009','cycle-atomic-1',
 '{"id":"cash-record-1","cycleId":"cycle-atomic-1","closedAt":"2027-01-01T22:00:00Z","cashCountedCents":15000,"varianceCents":0}'::jsonb
);

do $$
declare p jsonb; rev bigint; result jsonb;
begin
 select payload,revision into p,rev from public.restaurant_app_state where restaurant_id='90000000-0000-0000-0000-000000000009';
 if rev<>8 then raise exception 'atomic closure did not increment revision exactly once'; end if;
 if p#>'{cashRegister,currentCycle}' is distinct from 'null'::jsonb then raise exception 'cash cycle was not closed'; end if;
 if jsonb_array_length(p#>'{cashRegister,closings}')<>1 then raise exception 'cash closure record was not appended exactly once'; end if;
 result:=public.atlas_close_cash_cycle(
  '90000000-0000-0000-0000-000000000009','cycle-atomic-1',
  '{"id":"cash-record-retry","cycleId":"cycle-atomic-1","closedAt":"2027-01-01T22:01:00Z"}'::jsonb
 );
 if coalesce((result->>'alreadyClosed')::boolean,false) is not true then raise exception 'replayed closure was not reported as already closed'; end if;
 if result#>>'{record,id}'<>'cash-record-1' then raise exception 'replay did not return the original closure record'; end if;
 select revision into rev from public.restaurant_app_state where restaurant_id='90000000-0000-0000-0000-000000000009';
 if rev<>8 then raise exception 'replayed closure changed the revision'; end if;
end $$;

insert into public.restaurant_app_state(restaurant_id,payload,revision,updated_at)
values ('91000000-0000-0000-0000-000000000009',
'{"cashRegister":{"currentCycle":{"id":"cycle-open-table"},"closings":[]},"employeePadSessionsByEmployee":{"owner_123456":{"activeTables":[{"id":"table-still-open"}]}}}'::jsonb,3,now());

do $$
declare failed boolean:=false; rev bigint;
begin
 begin
  perform public.atlas_close_cash_cycle(
   '91000000-0000-0000-0000-000000000009','cycle-open-table',
   '{"id":"cash-record-open","cycleId":"cycle-open-table","closedAt":"2027-01-01T22:00:00Z"}'::jsonb
  );
 exception when check_violation then failed:=true;
 end;
 if not failed then raise exception 'cash cycle with an open table was closed'; end if;
 select revision into rev from public.restaurant_app_state where restaurant_id='91000000-0000-0000-0000-000000000009';
 if rev<>3 then raise exception 'failed closure changed restaurant revision'; end if;
end $$;


insert into public.restaurant_app_state(restaurant_id,payload,revision,updated_at)
values ('92000000-0000-0000-0000-000000000009',
'{"cashRegister":{"currentCycle":{"id":"cycle-no-role"},"closings":[]}}'::jsonb,5,now());

select set_config('request.jwt.claim.test_manager','false',true);
do $unauthorized$
declare failed boolean:=false; rev bigint;
begin
 begin
  perform public.atlas_close_cash_cycle(
   '92000000-0000-0000-0000-000000000009','cycle-no-role',
   '{"id":"cash-record-no-role","cycleId":"cycle-no-role","closedAt":"2027-01-01T22:00:00Z"}'::jsonb
  );
 exception when insufficient_privilege then failed:=true;
 end;
 if not failed then raise exception 'non-manager account was allowed to close cash'; end if;
 select revision into rev from public.restaurant_app_state where restaurant_id='92000000-0000-0000-0000-000000000009';
 if rev<>5 then raise exception 'unauthorized cash closure changed restaurant revision'; end if;
end $unauthorized$;

rollback;
