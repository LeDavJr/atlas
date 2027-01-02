begin;
select set_config('request.jwt.claim.sub','90000000-0000-0000-0000-000000000009',true);
select set_config('request.jwt.claim.test_manager','true',true);
select set_config('request.jwt.claim.role','authenticated',true);

insert into public.restaurant_app_state(restaurant_id,payload,revision,updated_at)
values ('90000000-0000-0000-0000-000000000009',
'{"cashRegister":{"settings":{"closureMode":"service"},"currentCycle":{"id":"cycle-atomic-1","status":"open","startedAt":"2027-01-01T10:00:00Z","fundCents":15000},"closings":[],"paymentArchive":[{"id":"pay-cash-1","method":"cash","amountCents":12000,"tipCents":0,"createdAt":"2027-01-01T12:00:00.000Z","tableName":"1"},{"id":"pay-card-1","method":"card","amountCents":8000,"tipCents":1000,"createdAt":"2027-01-01T12:30:00.000Z","tableName":"2"},{"id":"pay-card-tip-overflow","method":"card","amountCents":1000,"tipCents":999999999999,"createdAt":"2027-01-01T12:45:00.000Z","tableName":"3"},{"id":"pay-zero","method":"cash","amountCents":0,"tipCents":0,"createdAt":"2027-01-01T12:50:00.000Z","tableName":"4"},{"id":"pay-voided","method":"cash","amountCents":9000,"tipCents":0,"createdAt":"2027-01-01T13:00:00.000Z","voidedAt":"2027-01-01T13:05:00.000Z"},{"id":"pay-malformed","method":"cash","amountCents":"not-a-number","tipCents":"invalid","createdAt":"2027-01-01T13:10:00.000Z"},{"id":"pay-invalid-date","method":"cash","amountCents":5000,"tipCents":0,"createdAt":"not-a-date"},{"id":"pay-future","method":"cash","amountCents":7000,"tipCents":0,"createdAt":"2099-01-01T00:00:00.000Z"},{"id":"pay-over-limit","method":"cash","amountCents":1000000001,"tipCents":0,"createdAt":"2027-01-01T14:00:00.000Z"}]},"employeePadSessionsByEmployee":{"owner_123456":{"activeTables":[],"completedOrders":[{"tableName":"2","paymentData":{"transactions":[{"id":"pay-card-1","method":"card","amountCents":8000,"tipCents":1000,"createdAt":"2027-01-01T12:30:00.000Z"}]}}]}},"employeePadSessions":{"activeTables":[],"completedOrders":[]}}'::jsonb,7,now());

select public.atlas_close_cash_cycle(
 '90000000-0000-0000-0000-000000000009','cycle-atomic-1',
 '{"id":"cash-record-1","cycleId":"cycle-atomic-1","closedAt":"1999-01-01T00:00:00Z","fundCents":999999,"cashCountedCents":27000,"revenueCents":999999,"tipsCardCents":999999,"cashReceivedCents":999999,"cashExpectedCents":999999,"varianceCents":999999,"payments":{"cash":999999},"transactionCount":999,"transactions":[{"id":"forged"}]}'::jsonb
);

do $$
declare p jsonb; rev bigint; result jsonb;
begin
 select payload,revision into p,rev from public.restaurant_app_state where restaurant_id='90000000-0000-0000-0000-000000000009';
 if rev<>8 then raise exception 'atomic closure did not increment revision exactly once'; end if;
 if p#>'{cashRegister,currentCycle}' is distinct from 'null'::jsonb then raise exception 'cash cycle was not closed'; end if;
 if jsonb_array_length(p#>'{cashRegister,closings}')<>1 then raise exception 'cash closure record was not appended exactly once'; end if;
 if (p#>>'{cashRegister,closings,0,revenueCents}')::bigint<>21000 then raise exception 'server did not derive revenue from persisted transactions'; end if;
 if (p#>>'{cashRegister,closings,0,fundCents}')::bigint<>15000 then raise exception 'server trusted client-supplied cash fund instead of persisted cycle fund'; end if;
 if (p#>>'{cashRegister,closings,0,cashReceivedCents}')::bigint<>12000 then raise exception 'server did not derive cash receipts from persisted transactions'; end if;
 if (p#>>'{cashRegister,closings,0,tipsCardCents}')::bigint<>2000 then raise exception 'server did not derive card tips from persisted transactions'; end if;
 if (p#>>'{cashRegister,closings,0,transactions,2,tipCents}')::bigint<>1000 then raise exception 'server did not cap an oversized card tip to its payment amount'; end if;
 if (p#>>'{cashRegister,closings,0,cashExpectedCents}')::bigint<>27000 then raise exception 'server did not derive expected cash'; end if;
 if (p#>>'{cashRegister,closings,0,varianceCents}')::bigint<>0 then raise exception 'server did not derive the cash variance'; end if;
 if (p#>>'{cashRegister,closings,0,transactionCount}')::integer<>3 then raise exception 'server did not deduplicate archive and legacy transactions or exclude voided payments'; end if;
 if (p#>>'{cashRegister,closings,0,payments,cash}')::bigint<>12000
    or (p#>>'{cashRegister,closings,0,payments,card}')::bigint<>9000 then raise exception 'server did not build method totals'; end if;
 if p#>>'{cashRegister,closings,0,closedAt}'='1999-01-01T00:00:00Z' then raise exception 'client-supplied closure timestamp was trusted'; end if;
 if p#>>'{cashRegister,closings,0,closedByUserId}'<>'90000000-0000-0000-0000-000000000009' then raise exception 'closure user identity was not recorded from auth'; end if;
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
'{"cashRegister":{"currentCycle":{"id":"cycle-open-table","status":"open","startedAt":"2027-01-01T10:00:00Z","fundCents":15000},"closings":[]},"employeePadSessionsByEmployee":{"owner_123456":{"activeTables":[{"id":"table-still-open"}]}}}'::jsonb,3,now());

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
