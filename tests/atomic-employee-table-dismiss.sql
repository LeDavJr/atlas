begin;
select set_config('request.jwt.claim.role','service_role',true);

insert into public.restaurant_app_state(restaurant_id,payload,revision,updated_at)
values ('60000000-0000-0000-0000-000000000006',
'{
 "employeeInvitations":{"employee_123456":{"accessEnabled":true}},
 "employeePadSessionsByEmployee":{"owner_123456":{"employee":{"firstName":"Owner"},"activeTables":[
   {"id":"session-dismiss1","tableName":"9","floorTableId":"floor-9","items":[],"sentOrders":[
     {"id":"ticket-dismiss1","source":"employee-pad","items":[{"productId":"coffee","quantity":2}]}
   ],"paymentData":{"transactions":[]}}
 ],"completedOrders":[]}},
 "serviceOrders":[{"id":"ticket-dismiss1","source":"employee-pad","employeeSessionId":"session-dismiss1","cancelledAt":null,"stockReturnedAt":null,"items":[{"productId":"coffee","quantity":2}]}],
 "stockProducts":[{"id":"coffee","quantity":3}],
 "floorPlanTableStates":{"floor-9":true},
 "activeTableLocks":{"floor:floor-9":{"ownerInviteId":"owner_123456","sessionId":"session-dismiss1","floorTableId":"floor-9"}}
}'::jsonb,10,now());

insert into public.atlas_stock_movement_ledger
 (restaurant_id,movement_id,product_id,quantity_change,reason,source_event_id,employee_id,metadata)
values
 ('60000000-0000-0000-0000-000000000006','ticket-dismiss1-stock-coffee','coffee',-2,'order',null,'employee_123456','{"orderId":"ticket-dismiss1"}'::jsonb);

-- A forged over-return must be rejected before the stock ledger is changed.
do $forged$
declare failed boolean:=false; p jsonb; rev bigint;
begin
 begin
  perform public.atlas_dismiss_employee_table(
   '60000000-0000-0000-0000-000000000006','employee_123456','wrong-owner','session-dismiss1',
   '[{"movementId":"forged-return","productId":"coffee","quantityChange":200,"reason":"table-dismiss","sourceEventId":"session-dismiss1","employeeId":"employee_123456"}]'::jsonb
  );
 exception when check_violation then failed:=true;
 end;
 if not failed then raise exception 'forged over-return was accepted'; end if;
 select payload,revision into p,rev from public.restaurant_app_state where restaurant_id='60000000-0000-0000-0000-000000000006';
 if (p#>>'{stockProducts,0,quantity}')::numeric<>3 or rev<>10 then raise exception 'forged return changed stock or revision'; end if;
end $forged$;

select public.atlas_dismiss_employee_table(
 '60000000-0000-0000-0000-000000000006','employee_123456','wrong-owner','session-dismiss1',
 '[{"movementId":"dismiss-session-dismiss1-coffee","productId":"coffee","quantityChange":2,"reason":"table-dismiss","sourceEventId":"session-dismiss1","employeeId":"employee_123456"}]'::jsonb
);

do $$
declare p jsonb; rev bigint; n integer;
begin
 select payload,revision into p,rev from public.restaurant_app_state where restaurant_id='60000000-0000-0000-0000-000000000006';
 if (p#>>'{stockProducts,0,quantity}')::numeric<>5 then raise exception 'dismissal did not restore stock exactly once'; end if;
 if jsonb_array_length(p#>'{employeePadSessionsByEmployee,owner_123456,activeTables}')<>0 then raise exception 'dismissal did not remove the owner table'; end if;
 if p#>>'{serviceOrders,0,cancelled}'<>'true' or not (p#>'{serviceOrders,0}' ? 'stockReturnedAt') then raise exception 'sent order was not cancelled and marked returned'; end if;
 if p#>>'{floorPlanTableStates,floor-9}'<>'false' then raise exception 'floor plan table was not released'; end if;
 if not (p->'employeeDismissedTableSessions' ? 'session-dismiss1') then raise exception 'dismissed table session tombstone missing'; end if;
 if p ? 'activeTableLocks' and (p->'activeTableLocks') ? 'floor:floor-9' then raise exception 'table lock was not released'; end if;
 select count(*) into n from public.atlas_stock_movement_ledger where restaurant_id='60000000-0000-0000-0000-000000000006';
 if n<>2 then raise exception 'dismissal stock movement ledger entry missing or unexpected'; end if;
 if rev<>12 then raise exception 'unexpected revision after atomic stock + dismissal: %',rev; end if;
end $$;

-- A retry after a lost response must not restore stock a second time.
select public.atlas_dismiss_employee_table(
 '60000000-0000-0000-0000-000000000006','employee_123456','owner_123456','session-dismiss1',
 '[{"movementId":"dismiss-session-dismiss1-coffee","productId":"coffee","quantityChange":2,"reason":"table-dismiss","sourceEventId":"session-dismiss1","employeeId":"employee_123456"}]'::jsonb
);
do $$
declare p jsonb; rev bigint;
begin
 select payload,revision into p,rev from public.restaurant_app_state where restaurant_id='60000000-0000-0000-0000-000000000006';
 if (p#>>'{stockProducts,0,quantity}')::numeric<>5 or rev<>12 then raise exception 'dismissal retry changed stock or revision'; end if;
end $$;

-- A table with an active payment must not be dismissed.
insert into public.restaurant_app_state(restaurant_id,payload,revision,updated_at)
values ('70000000-0000-0000-0000-000000000007',
'{"employeeInvitations":{"employee_123456":{"accessEnabled":true}},"employeePadSessionsByEmployee":{"owner_123456":{"activeTables":[{"id":"session-paid1","tableName":"10","items":[],"sentOrders":[],"paymentData":{"transactions":[{"id":"pay-1","amount":100,"voidedAt":null}]}}],"completedOrders":[]}},"stockProducts":[{"id":"coffee","quantity":3}],"serviceOrders":[]}'::jsonb,4,now());
do $$
declare failed boolean:=false; p jsonb; rev bigint;
begin
 begin
  perform public.atlas_dismiss_employee_table(
   '70000000-0000-0000-0000-000000000007','employee_123456','owner_123456','session-paid1','[]'::jsonb
  );
 exception when check_violation then failed:=true;
 end;
 if not failed then raise exception 'table with active payment was dismissed'; end if;
 select payload,revision into p,rev from public.restaurant_app_state where restaurant_id='70000000-0000-0000-0000-000000000007';
 if rev<>4 or jsonb_array_length(p#>'{employeePadSessionsByEmployee,owner_123456,activeTables}')<>1 then
   raise exception 'payment-protected dismissal caused side effects';
 end if;
end $$;


-- A revoked employee must not receive a successful idempotent replay (authorization is checked first).
update public.restaurant_app_state
set payload=jsonb_set(payload,'{employeeInvitations,employee_123456,accessEnabled}','false'::jsonb,true)
where restaurant_id='60000000-0000-0000-0000-000000000006';
do $guard$
declare failed boolean:=false;
begin
 begin
  perform public.atlas_dismiss_employee_table(
   '60000000-0000-0000-0000-000000000006','employee_123456','owner_123456','session-dismiss1',
   '[{"movementId":"dismiss-session-dismiss1-coffee","productId":"coffee","quantityChange":2,"reason":"table-dismiss","sourceEventId":"session-dismiss1","employeeId":"employee_123456"}]'::jsonb
  );
 exception when insufficient_privilege then failed:=true;
 end;
 if not failed then raise exception 'revoked employee received successful dismissal replay'; end if;
end $guard$;


-- Draft items with local-only stock deductions cannot be returned without ledger proof.
insert into public.restaurant_app_state(restaurant_id,payload,revision,updated_at)
values ('80000000-0000-0000-0000-000000000008',
'{"employeeInvitations":{"employee_123456":{"accessEnabled":true}},"employeePadSessionsByEmployee":{"owner_123456":{"activeTables":[{"id":"session-draft1","items":[{"productId":"coffee","quantity":1,"stockDeducted":true,"baseStockDeducted":true}],"sentOrders":[],"paymentData":{"transactions":[]}}]}},"stockProducts":[{"id":"coffee","quantity":2}],"serviceOrders":[]}'::jsonb,7,now());
do $draft$
declare failed boolean:=false; p jsonb; rev bigint;
begin
 begin
  perform public.atlas_dismiss_employee_table(
   '80000000-0000-0000-0000-000000000008','employee_123456','owner_123456','session-draft1',
   '[{"movementId":"dismiss-session-draft1-coffee","productId":"coffee","quantityChange":1,"reason":"table-dismiss","sourceEventId":"session-draft1","employeeId":"employee_123456"}]'::jsonb
  );
 exception when check_violation then failed:=true;
 end;
 if not failed then raise exception 'unverified draft stock return was accepted'; end if;
 select payload,revision into p,rev from public.restaurant_app_state where restaurant_id='80000000-0000-0000-0000-000000000008';
 if rev<>7 or jsonb_array_length(p#>'{employeePadSessionsByEmployee,owner_123456,activeTables}')<>1 then
   raise exception 'unverified draft return changed table or revision';
 end if;
end $draft$;


-- A new versioned menu draft has not deducted stock and can be safely
-- discarded with its table without fabricating a stock return.
insert into public.restaurant_app_state(restaurant_id,payload,revision,updated_at)
values ('90000000-0000-0000-0000-000000000009',
'{
 "employeeInvitations":{"employee_123456":{"accessEnabled":true}},
 "employeePadSessionsByEmployee":{"owner_123456":{"activeTables":[
  {"id":"session-menu-draft1","tableName":"11","items":[
   {"type":"menu","menuStockLedgerVersion":1,"stockDeducted":false,"menuSelections":[{"productId":"coffee","name":"Cafe","baseStockDeductions":[{"stockProductId":"coffee","quantity":1}]}]}
  ],"sentOrders":[],"paymentData":{"transactions":[]}}
 ],"completedOrders":[]}},
 "stockProducts":[{"id":"coffee","quantity":5}],
 "serviceOrders":[]
}'::jsonb,3,now());

select public.atlas_dismiss_employee_table(
 '90000000-0000-0000-0000-000000000009','employee_123456','owner_123456','session-menu-draft1','[]'::jsonb
);
do $versioned_menu_draft$
declare p jsonb; rev bigint; n integer;
begin
 select payload,revision into p,rev from public.restaurant_app_state where restaurant_id='90000000-0000-0000-0000-000000000009';
 if jsonb_array_length(p#>'{employeePadSessionsByEmployee,owner_123456,activeTables}')<>0 then
   raise exception 'versioned undeducted menu draft prevented safe table dismissal';
 end if;
 if (p#>>'{stockProducts,0,quantity}')::numeric<>5 then
   raise exception 'undeducted menu draft fabricated a stock return';
 end if;
 select count(*) into n from public.atlas_stock_movement_ledger where restaurant_id='90000000-0000-0000-0000-000000000009';
 if n<>0 or rev<>4 then raise exception 'undeducted menu dismissal unexpectedly changed stock ledger'; end if;
end $versioned_menu_draft$;

rollback;
