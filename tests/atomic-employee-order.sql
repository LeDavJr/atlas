begin;
select set_config('request.jwt.claim.role','service_role',true);
insert into public.restaurant_app_state(restaurant_id,payload,revision,updated_at)
values ('20000000-0000-0000-0000-000000000002',
'{
 "employeeInvitations":{"employee_123456":{"accessEnabled":true}},
 "employeePadSessionsByEmployee":{"employee_123456":{"employee":{"firstName":"A","lastName":"B"},"activeTables":[{"id":"session-12345","tableName":"12","items":[{"lineId":"line-coffee-1","productId":"coffee","quantity":2,"stockDeductions":[{"lineId":"ticket-abc123-line-1","productId":"coffee","quantity":2}]}],"sentOrders":[],"pendingOrderCommit":{"order":{"id":"ticket-abc123"}}}],"completedOrders":[]}},
 "stockProducts":[{"id":"coffee","quantity":10},{"id":"milk","quantity":5,"unit":"L"}],
 "serviceOrders":[]
}'::jsonb,1,now());

-- The command, table snapshot, stock ledger and stock quantity commit together.
select public.atlas_commit_employee_order(
 '20000000-0000-0000-0000-000000000002','employee_123456','employee_123456','session-12345',
 '{"id":"ticket-abc123","source":"employee-pad","employeeSessionId":"session-12345","tableName":"12","items":[{"lineId":"line-coffee-1","productId":"coffee","quantity":2,"stockDeductions":[{"lineId":"ticket-abc123-line-1","productId":"coffee","quantity":2}]}]}'::jsonb,
 '[]'::jsonb,
 '[{"movementId":"ticket-abc123-coffee","productId":"coffee","quantityChange":-2,"reason":"order","sourceEventId":"ticket-abc123","metadata":{"orderId":"ticket-abc123","lineId":"line-coffee-1"},"employeeId":"employee_123456"}]'::jsonb
);
do $$
declare p jsonb; rev bigint; n integer;
begin
 select payload,revision into p,rev from public.restaurant_app_state where restaurant_id='20000000-0000-0000-0000-000000000002';
 if (p#>>'{stockProducts,0,quantity}')::numeric<>8 then raise exception 'stock not deducted'; end if;
 if jsonb_array_length(p->'serviceOrders')<>1 then raise exception 'service order not appended once'; end if;
 if jsonb_array_length(p#>'{employeePadSessionsByEmployee,employee_123456,activeTables,0,sentOrders}')<>1 then raise exception 'table sentOrders not updated'; end if;
 if (p#>>'{employeePadSessionsByEmployee,employee_123456,activeTables,0,tableRevision}')::bigint<>1 then raise exception 'atomic order did not advance per-table revision'; end if;
 if jsonb_array_length(p#>'{employeePadSessionsByEmployee,employee_123456,activeTables,0,items}')<>0 then raise exception 'remaining draft not saved'; end if;
 if (p#>'{employeePadSessionsByEmployee,employee_123456,activeTables,0}') ? 'pendingOrderCommit' then raise exception 'committed table retained pending order envelope'; end if;
 if rev<>3 then raise exception 'expected one atomic commit revision delta of 2, got %',rev; end if;
 select count(*) into n from public.atlas_stock_movement_ledger where restaurant_id='20000000-0000-0000-0000-000000000002';
 if n<>1 then raise exception 'ledger entry missing'; end if;
end $$;

-- Replaying the exact order and movement must not duplicate or deduct again.
select public.atlas_commit_employee_order(
 '20000000-0000-0000-0000-000000000002','employee_123456','employee_123456','session-12345',
 '{"id":"ticket-abc123","source":"employee-pad","employeeSessionId":"session-12345","tableName":"12","items":[{"lineId":"line-coffee-1","productId":"coffee","quantity":2,"stockDeductions":[{"lineId":"ticket-abc123-line-1","productId":"coffee","quantity":2}]}]}'::jsonb,
 '[]'::jsonb,
 '[{"movementId":"ticket-abc123-coffee","productId":"coffee","quantityChange":-2,"reason":"order","sourceEventId":"ticket-abc123","metadata":{"orderId":"ticket-abc123","lineId":"line-coffee-1"},"employeeId":"employee_123456"}]'::jsonb
);
do $$
declare p jsonb; rev bigint;
begin
 select payload,revision into p,rev from public.restaurant_app_state where restaurant_id='20000000-0000-0000-0000-000000000002';
 if (p#>>'{stockProducts,0,quantity}')::numeric<>8 or rev<>3 then raise exception 'retry changed stock or revision'; end if;
 if jsonb_array_length(p->'serviceOrders')<>1 then raise exception 'retry duplicated service order'; end if;
 if jsonb_array_length(p#>'{employeePadSessionsByEmployee,employee_123456,activeTables,0,sentOrders}')<>1 then raise exception 'retry duplicated table order'; end if;
end $$;

-- Insufficient stock must roll back both the order and all stock ledger rows.
do $$
declare failed boolean:=false; p jsonb; rev bigint; n integer;
begin
 begin
  perform public.atlas_commit_employee_order(
   '20000000-0000-0000-0000-000000000002','employee_123456','employee_123456','session-12345',
   '{"id":"ticket-fail1","source":"employee-pad","employeeSessionId":"session-12345","items":[{"lineId":"ticket-fail1-line-1","productId":"milk","quantity":99,"stockDeductions":[{"lineId":"ticket-fail1-line-2","productId":"milk","quantity":99}]}]}'::jsonb,
   '[]'::jsonb,
   '[{"movementId":"ticket-fail1-milk","productId":"milk","quantityChange":-99,"reason":"order","sourceEventId":"ticket-fail1","metadata":{"orderId":"ticket-fail1","lineId":"ticket-fail1-line-1"},"employeeId":"employee_123456"}]'::jsonb
  );
 exception when others then failed:=true;
 end;
 if not failed then raise exception 'insufficient stock order accepted'; end if;
 select payload,revision into p,rev from public.restaurant_app_state where restaurant_id='20000000-0000-0000-0000-000000000002';
 select count(*) into n from public.atlas_stock_movement_ledger where restaurant_id='20000000-0000-0000-0000-000000000002' and movement_id='ticket-fail1-milk';
 if n<>0 or rev<>3 or jsonb_array_length(p->'serviceOrders')<>1 then raise exception 'failed order partially committed'; end if;
end $$;

-- A valid ticket cannot carry an unrelated product movement.
do $$
declare failed boolean:=false; p jsonb; rev bigint; n integer;
begin
 begin
  perform public.atlas_commit_employee_order(
   '20000000-0000-0000-0000-000000000002','employee_123456','employee_123456','session-12345',
   '{"id":"ticket-unrelated1","source":"employee-pad","employeeSessionId":"session-12345","items":[{"lineId":"ticket-unrelated1-line-1","productId":"coffee","quantity":1,"recipeStockDeductions":[{"stockProductId":"milk","quantity":1}],"stockDeductions":[{"lineId":"ticket-unrelated1-line-2","productId":"milk","quantity":1}]}]}'::jsonb,
   '[]'::jsonb,
   '[{"movementId":"ticket-unrelated1-milk","productId":"milk","quantityChange":-1,"reason":"order","metadata":{"orderId":"ticket-unrelated1","lineId":"ticket-unrelated1-line-1"}}]'::jsonb
  );
 exception when check_violation then failed:=true;
 end;
 if not failed then raise exception 'unrelated product stock movement was accepted'; end if;
 select payload,revision into p,rev from public.restaurant_app_state where restaurant_id='20000000-0000-0000-0000-000000000002';
 select count(*) into n from public.atlas_stock_movement_ledger where restaurant_id='20000000-0000-0000-0000-000000000002' and movement_id='ticket-unrelated1-milk';
 if n<>0 or rev<>3 or (p#>>'{stockProducts,1,quantity}')::numeric<>5 then
   raise exception 'unrelated movement rejection caused stock side effects';
 end if;
end $$;

-- Foreign table ownership is resolved by the immutable session ID, not actor ID.
insert into public.restaurant_app_state(restaurant_id,payload,revision,updated_at)
values ('30000000-0000-0000-0000-000000000003',
'{"employeeInvitations":{"employee_123456":{"accessEnabled":true}},"employeePadSessionsByEmployee":{"owner_123456":{"employee":{"firstName":"Owner"},"activeTables":[{"id":"session-foreign1","tableName":"7","items":[],"sentOrders":[]}],"completedOrders":[]},"employee_123456":{"employee":{"firstName":"Actor"},"activeTables":[],"completedOrders":[]}},"stockProducts":[{"id":"coffee","quantity":5}],"serviceOrders":[]}'::jsonb,1,now());
select public.atlas_commit_employee_order(
 '30000000-0000-0000-0000-000000000003','employee_123456','wrong_owner','session-foreign1',
 '{"id":"ticket-foreign1","source":"employee-pad","employeeSessionId":"session-foreign1","tableName":"7","items":[{"lineId":"line-foreign-coffee","productId":"coffee","quantity":1,"stockDeductions":[{"lineId":"ticket-foreign1-line-1","productId":"coffee","quantity":1}]}]}'::jsonb,
 '[]'::jsonb,
 '[{"movementId":"ticket-foreign1-coffee","productId":"coffee","quantityChange":-1,"reason":"order","sourceEventId":"ticket-foreign1","metadata":{"orderId":"ticket-foreign1","lineId":"line-foreign-coffee"},"employeeId":"employee_123456"}]'::jsonb
);
do $$
declare p jsonb;
begin
 select payload into p from public.restaurant_app_state where restaurant_id='30000000-0000-0000-0000-000000000003';
 if jsonb_array_length(p#>'{employeePadSessionsByEmployee,owner_123456,activeTables,0,sentOrders}')<>1 then raise exception 'foreign owner table was not updated'; end if;
 if jsonb_array_length(p#>'{employeePadSessionsByEmployee,employee_123456,activeTables}')<>0 then raise exception 'foreign order was written to actor table'; end if;
end $$;

-- Reusing an order ID with different content must be rejected before stock changes.
do $$
declare failed boolean:=false; p jsonb; rev bigint;
begin
 begin
  perform public.atlas_commit_employee_order(
   '20000000-0000-0000-0000-000000000002','employee_123456','employee_123456','session-12345',
   '{"id":"ticket-abc123","source":"employee-pad","employeeSessionId":"session-12345","tableName":"12","items":[{"lineId":"ticket-abc123-line-1","productId":"coffee","quantity":99,"stockDeductions":[{"lineId":"ticket-abc123-line-2","productId":"coffee","quantity":99}]}]}'::jsonb,
   '[]'::jsonb,
   '[{"movementId":"ticket-abc123-different","productId":"coffee","quantityChange":-1,"reason":"order","sourceEventId":"ticket-abc123","metadata":{"orderId":"ticket-abc123","lineId":"line-coffee-1"},"employeeId":"employee_123456"}]'::jsonb
  );
 exception when check_violation or unique_violation then failed:=true;
 end;
 if not failed then raise exception 'order ID reuse with different content was accepted'; end if;
 select payload,revision into p,rev from public.restaurant_app_state where restaurant_id='20000000-0000-0000-0000-000000000002';
 if (p#>>'{stockProducts,0,quantity}')::numeric<>8 or rev<>3 then raise exception 'conflicting order changed stock or revision'; end if;
end $$;

-- Missing table and disabled employee access must both reject without side effects.
insert into public.restaurant_app_state(restaurant_id,payload,revision,updated_at)
values ('40000000-0000-0000-0000-000000000004',
'{"employeeInvitations":{"employee_123456":{"accessEnabled":true},"disabled_123456":{"accessEnabled":false}},"employeePadSessionsByEmployee":{"employee_123456":{"activeTables":[],"completedOrders":[]}},"stockProducts":[{"id":"coffee","quantity":5}],"serviceOrders":[]}'::jsonb,7,now());

do $$
declare failed boolean:=false; p jsonb; rev bigint; n integer;
begin
 begin
  perform public.atlas_commit_employee_order(
   '40000000-0000-0000-0000-000000000004','employee_123456','employee_123456','session-missing1',
   '{"id":"ticket-missing1","source":"employee-pad","employeeSessionId":"session-missing1","items":[{"lineId":"ticket-missing1-line-1","productId":"coffee","quantity":1,"stockDeductions":[{"lineId":"ticket-missing1-line-2","productId":"coffee","quantity":1}]}]}'::jsonb,
   '[]'::jsonb,
   '[{"movementId":"ticket-missing1-coffee","productId":"coffee","quantityChange":-1,"reason":"order","sourceEventId":"ticket-missing1","metadata":{"orderId":"ticket-missing1","lineId":"ticket-missing1-line-1"},"employeeId":"employee_123456"}]'::jsonb
  );
 exception when no_data_found then failed:=true;
 end;
 if not failed then raise exception 'missing table was accepted'; end if;

 failed:=false;
 begin
  perform public.atlas_commit_employee_order(
   '40000000-0000-0000-0000-000000000004','disabled_123456','disabled_123456','session-disabled1',
   '{"id":"ticket-disabled1","source":"employee-pad","employeeSessionId":"session-disabled1","items":[{"lineId":"ticket-disabled1-line-1","productId":"coffee","quantity":1,"stockDeductions":[{"lineId":"ticket-disabled1-line-2","productId":"coffee","quantity":1}]}]}'::jsonb,
   '[]'::jsonb,
   '[{"movementId":"ticket-disabled1-coffee","productId":"coffee","quantityChange":-1,"reason":"order","sourceEventId":"ticket-disabled1","metadata":{"orderId":"ticket-disabled1","lineId":"ticket-disabled1-line-1"},"employeeId":"disabled_123456"}]'::jsonb
  );
 exception when insufficient_privilege then failed:=true;
 end;
 if not failed then raise exception 'disabled employee access was accepted'; end if;

 select payload,revision into p,rev from public.restaurant_app_state where restaurant_id='40000000-0000-0000-0000-000000000004';
 select count(*) into n from public.atlas_stock_movement_ledger where restaurant_id='40000000-0000-0000-0000-000000000004';
 if rev<>7 or n<>0 or (p#>>'{stockProducts,0,quantity}')::numeric<>5 then
   raise exception 'rejected employee order caused side effects';
 end if;
end $$;

-- Orders containing no stock-managed products must still commit atomically.
insert into public.restaurant_app_state(restaurant_id,payload,revision,updated_at)
values ('50000000-0000-0000-0000-000000000005',
'{"employeeInvitations":{"employee_123456":{"accessEnabled":true}},"employeePadSessionsByEmployee":{"employee_123456":{"activeTables":[{"id":"session-nostock1","tableName":"5","items":[],"sentOrders":[]}],"completedOrders":[]}},"stockProducts":[],"serviceOrders":[]}'::jsonb,4,now());
select public.atlas_commit_employee_order(
 '50000000-0000-0000-0000-000000000005','employee_123456','employee_123456','session-nostock1',
 '{"id":"ticket-nostock1","source":"employee-pad","employeeSessionId":"session-nostock1","items":[{"lineId":"ticket-nostock1-line-1","productId":"service","quantity":1}]}'::jsonb,
 '[]'::jsonb,
 '[]'::jsonb
);
do $$
declare p jsonb; rev bigint;
begin
 select payload,revision into p,rev from public.restaurant_app_state where restaurant_id='50000000-0000-0000-0000-000000000005';
 if rev<>5 or jsonb_array_length(p->'serviceOrders')<>1 then raise exception 'order without stock movements did not commit'; end if;
 if jsonb_array_length(p#>'{employeePadSessionsByEmployee,employee_123456,activeTables,0,sentOrders}')<>1 then raise exception 'no-stock order missing from table'; end if;
end $$;

-- Menu child tickets must atomically deduct their recipe ingredients.
update public.restaurant_app_state
set payload=jsonb_set(payload,'{stockProducts}',(payload->'stockProducts')||jsonb_build_array(
  '{"id":"cocktail","quantity":20,"recipeIngredients":[{"productId":"milk","quantity":0.1,"unit":"L"}]}'::jsonb
),true)
where restaurant_id='20000000-0000-0000-0000-000000000002';

select public.atlas_commit_employee_order(
 '20000000-0000-0000-0000-000000000002','employee_123456','employee_123456','session-12345',
 '{"id":"ticket-menu123","source":"employee-pad","employeeSessionId":"session-12345","tableName":"12","items":[{"lineId":"ticket-menu123-line-1","productId":"cocktail","quantity":1,"stockDeductions":[{"lineId":"ticket-menu123-line-2","productId":"milk","quantity":0.1}]}]}'::jsonb,
 '[]'::jsonb,
 '[{"movementId":"ticket-menu123-milk","productId":"milk","quantityChange":-0.1,"reason":"order","sourceEventId":"ticket-menu123","metadata":{"orderId":"ticket-menu123","lineId":"ticket-menu123-line-1"},"employeeId":"employee_123456"}]'::jsonb
);
do $menu_test$
declare p jsonb; rev bigint; n integer;
begin
 select payload,revision into p,rev from public.restaurant_app_state where restaurant_id='20000000-0000-0000-0000-000000000002';
 if (p#>>'{stockProducts,1,quantity}')::numeric<>4.9 then raise exception 'menu recipe ingredient was not deducted exactly'; end if;
 if jsonb_array_length(p->'serviceOrders')<>2 then raise exception 'menu child ticket was not appended'; end if;
 select count(*) into n from public.atlas_stock_movement_ledger
 where restaurant_id='20000000-0000-0000-0000-000000000002' and movement_id='ticket-menu123-milk';
 if n<>1 or rev<>5 then raise exception 'menu recipe stock ledger did not commit atomically'; end if;
end $menu_test$;


-- A direct stock product cannot be sent with an empty stock deduction list.
do $direct_stock_guard$
declare failed boolean:=false; p jsonb; rev bigint;
begin
 begin
  perform public.atlas_commit_employee_order(
   '20000000-0000-0000-0000-000000000002','employee_123456','employee_123456','session-12345',
   '{"id":"ticket-underbase","source":"employee-pad","employeeSessionId":"session-12345","tableName":"12","items":[{"lineId":"ticket-underbase-line-1","productId":"coffee","quantity":1,"stockDeductions":[]}]}'::jsonb,
   '[]'::jsonb,
   '[]'::jsonb
  );
 exception when check_violation then failed:=true;
 end;
 if not failed then raise exception 'direct stock product was accepted without its base deduction'; end if;
 select payload,revision into p,rev from public.restaurant_app_state where restaurant_id='20000000-0000-0000-0000-000000000002';
 if rev<>5 or jsonb_array_length(p->'serviceOrders')<>2 or (p#>>'{stockProducts,0,quantity}')::numeric<>8 then
   raise exception 'rejected under-reported direct stock order caused side effects';
 end if;
end $direct_stock_guard$;


-- A modified PAD cannot under-report a persisted recipe's ingredient quantity.
do $recipe_underreport_guard$
declare failed boolean:=false; p jsonb; rev bigint; n integer;
begin
 begin
  perform public.atlas_commit_employee_order(
   '20000000-0000-0000-0000-000000000002','employee_123456','employee_123456','session-12345',
   '{"id":"ticket-recipe-under1","source":"employee-pad","employeeSessionId":"session-12345","tableName":"12","items":[{"lineId":"ticket-recipe-under1-line-1","productId":"cocktail","quantity":1,"stockDeductions":[{"lineId":"ticket-recipe-under1-line-2","productId":"milk","quantity":0.01}]}]}'::jsonb,
   '[]'::jsonb,
   '[{"movementId":"ticket-recipe-under1-milk","productId":"milk","quantityChange":-0.01,"reason":"order","metadata":{"orderId":"ticket-recipe-under1","lineId":"ticket-recipe-under1-line-1"}}]'::jsonb
  );
 exception when check_violation then failed:=true;
 end;
 if not failed then raise exception 'under-reported recipe ingredient deduction was accepted'; end if;
 select payload,revision into p,rev from public.restaurant_app_state where restaurant_id='20000000-0000-0000-0000-000000000002';
 select count(*) into n from public.atlas_stock_movement_ledger where restaurant_id='20000000-0000-0000-0000-000000000002' and movement_id='ticket-recipe-under1-milk';
 if n<>0 or rev<>5 or (p#>>'{stockProducts,1,quantity}')::numeric<>4.9 then
   raise exception 'rejected recipe under-report caused stock side effects';
 end if;
end $recipe_underreport_guard$;


-- Repeated recipe entries for the same stock product must be aggregated.
update public.restaurant_app_state
set payload=jsonb_set(payload,'{stockProducts,2,recipeIngredients}',
 '[{"productId":"milk","quantity":0.1,"unit":"L"},{"productId":"milk","quantity":0.1,"unit":"L"}]'::jsonb,true)
where restaurant_id='20000000-0000-0000-0000-000000000002';

do $recipe_duplicate_underreport_guard$
declare failed boolean:=false; p jsonb; rev bigint; n integer;
begin
 begin
  perform public.atlas_commit_employee_order(
   '20000000-0000-0000-0000-000000000002','employee_123456','employee_123456','session-12345',
   '{"id":"ticket-recipe-dup-under1","source":"employee-pad","employeeSessionId":"session-12345","tableName":"12","items":[{"lineId":"ticket-recipe-dup-under1-line-1","productId":"cocktail","quantity":1,"stockDeductions":[{"lineId":"ticket-recipe-dup-under1-line-2","productId":"milk","quantity":0.1}]}]}'::jsonb,
   '[]'::jsonb,
   '[{"movementId":"ticket-recipe-dup-under1-milk","productId":"milk","quantityChange":-0.1,"reason":"order","metadata":{"orderId":"ticket-recipe-dup-under1","lineId":"ticket-recipe-dup-under1-line-1"}}]'::jsonb
  );
 exception when check_violation then failed:=true;
 end;
 if not failed then raise exception 'duplicate recipe ingredient requirements were not aggregated'; end if;
 select payload,revision into p,rev from public.restaurant_app_state where restaurant_id='20000000-0000-0000-0000-000000000002';
 select count(*) into n from public.atlas_stock_movement_ledger where restaurant_id='20000000-0000-0000-0000-000000000002' and movement_id='ticket-recipe-dup-under1-milk';
 if n<>0 or rev<>5 or (p#>>'{stockProducts,1,quantity}')::numeric<>4.9 then
   raise exception 'rejected duplicate recipe under-report caused stock side effects';
 end if;
end $recipe_duplicate_underreport_guard$;

update public.restaurant_app_state
set payload=jsonb_set(payload,'{stockProducts,2,recipeIngredients}',
 '[{"productId":"milk","quantity":0.1,"unit":"L"}]'::jsonb,true)
where restaurant_id='20000000-0000-0000-0000-000000000002';

-- Option stock requirements come from the persisted option-group definition.
update public.restaurant_app_state
set payload=jsonb_set(payload,'{optionGroups}', '[{"id":"extras","options":[{"id":"extra-milk","name":"Lait","stockProductId":"milk","stockQuantity":0.2}]}]'::jsonb,true)
where restaurant_id='20000000-0000-0000-0000-000000000002';

do $option_underreport_guard$
declare failed boolean:=false; p jsonb; rev bigint; n integer;
begin
 begin
  perform public.atlas_commit_employee_order(
   '20000000-0000-0000-0000-000000000002','employee_123456','employee_123456','session-12345',
   '{"id":"ticket-option-under1","source":"employee-pad","employeeSessionId":"session-12345","tableName":"12","items":[{"lineId":"ticket-option-under1-line-1","productId":"service","quantity":1,"options":[{"id":"extra-milk","stockProductId":"milk","stockQuantity":0.001}],"stockDeductions":[{"lineId":"ticket-option-under1-line-2","productId":"milk","quantity":0.001}]}]}'::jsonb,
   '[]'::jsonb,
   '[{"movementId":"ticket-option-under1-milk","productId":"milk","quantityChange":-0.001,"reason":"order","metadata":{"orderId":"ticket-option-under1","lineId":"ticket-option-under1-line-1"}}]'::jsonb
  );
 exception when check_violation then failed:=true;
 end;
 if not failed then raise exception 'under-reported option stock deduction was accepted'; end if;
 select payload,revision into p,rev from public.restaurant_app_state where restaurant_id='20000000-0000-0000-0000-000000000002';
 select count(*) into n from public.atlas_stock_movement_ledger where restaurant_id='20000000-0000-0000-0000-000000000002' and movement_id='ticket-option-under1-milk';
 if n<>0 or rev<>5 or (p#>>'{stockProducts,1,quantity}')::numeric<>4.9 then
   raise exception 'rejected option under-report caused stock side effects';
 end if;
end $option_underreport_guard$;


-- A correctly configured option stock deduction is accepted at its exact amount.
select public.atlas_commit_employee_order(
 '20000000-0000-0000-0000-000000000002','employee_123456','employee_123456','session-12345',
 '{"id":"ticket-option-valid1","source":"employee-pad","employeeSessionId":"session-12345","tableName":"12","items":[{"lineId":"ticket-option-valid1-line-1","productId":"service","quantity":1,"options":[{"id":"extra-milk","groupId":"extras","stockProductId":"milk","stockQuantity":0.2}],"stockDeductions":[{"lineId":"ticket-option-valid1-line-2","productId":"milk","quantity":0.2}]}]}'::jsonb,
 '[]'::jsonb,
 '[{"movementId":"ticket-option-valid1-milk","productId":"milk","quantityChange":-0.2,"reason":"order","metadata":{"orderId":"ticket-option-valid1","lineId":"ticket-option-valid1-line-1"}}]'::jsonb
);
do $option_valid_guard$
declare p jsonb; rev bigint; n integer;
begin
 select payload,revision into p,rev from public.restaurant_app_state where restaurant_id='20000000-0000-0000-0000-000000000002';
 select count(*) into n from public.atlas_stock_movement_ledger where restaurant_id='20000000-0000-0000-0000-000000000002' and movement_id='ticket-option-valid1-milk';
 if n<>1 or rev<>7 or (p#>>'{stockProducts,1,quantity}')::numeric<>4.7 then
   raise exception 'valid configured option deduction did not commit exactly';
 end if;
end $option_valid_guard$;


-- Configured option stock is multiplied by the ordered line quantity.
do $option_quantity_underreport_guard$
declare failed boolean:=false; p jsonb; rev bigint; n integer;
begin
 begin
  perform public.atlas_commit_employee_order(
   '20000000-0000-0000-0000-000000000002','employee_123456','employee_123456','session-12345',
   '{"id":"ticket-option-qty-under1","source":"employee-pad","employeeSessionId":"session-12345","tableName":"12","items":[{"lineId":"ticket-option-qty-under1-line-1","productId":"service","quantity":2,"options":[{"id":"extra-milk","groupId":"extras","stockProductId":"milk","stockQuantity":0.2}],"stockDeductions":[{"lineId":"ticket-option-qty-under1-line-2","productId":"milk","quantity":0.2}]}]}'::jsonb,
   '[]'::jsonb,
   '[{"movementId":"ticket-option-qty-under1-milk","productId":"milk","quantityChange":-0.2,"reason":"order","metadata":{"orderId":"ticket-option-qty-under1","lineId":"ticket-option-qty-under1-line-1"}}]'::jsonb
  );
 exception when check_violation then failed:=true;
 end;
 if not failed then raise exception 'option stock was not multiplied by ordered quantity'; end if;
 select payload,revision into p,rev from public.restaurant_app_state where restaurant_id='20000000-0000-0000-0000-000000000002';
 select count(*) into n from public.atlas_stock_movement_ledger where restaurant_id='20000000-0000-0000-0000-000000000002' and movement_id='ticket-option-qty-under1-milk';
 if n<>0 or rev<>7 or (p#>>'{stockProducts,1,quantity}')::numeric<>4.7 then
   raise exception 'rejected multiplied option under-report caused stock side effects';
 end if;
end $option_quantity_underreport_guard$;

select public.atlas_commit_employee_order(
 '20000000-0000-0000-0000-000000000002','employee_123456','employee_123456','session-12345',
 '{"id":"ticket-option-qty-valid1","source":"employee-pad","employeeSessionId":"session-12345","tableName":"12","items":[{"lineId":"ticket-option-qty-valid1-line-1","productId":"service","quantity":2,"options":[{"id":"extra-milk","groupId":"extras","stockProductId":"milk","stockQuantity":0.2}],"stockDeductions":[{"lineId":"ticket-option-qty-valid1-line-2","productId":"milk","quantity":0.4}]}]}'::jsonb,
 '[]'::jsonb,
 '[{"movementId":"ticket-option-qty-valid1-milk","productId":"milk","quantityChange":-0.4,"reason":"order","metadata":{"orderId":"ticket-option-qty-valid1","lineId":"ticket-option-qty-valid1-line-1"}}]'::jsonb
);
do $option_quantity_valid_guard$
declare p jsonb; rev bigint; n integer;
begin
 select payload,revision into p,rev from public.restaurant_app_state where restaurant_id='20000000-0000-0000-0000-000000000002';
 select count(*) into n from public.atlas_stock_movement_ledger where restaurant_id='20000000-0000-0000-0000-000000000002' and movement_id='ticket-option-qty-valid1-milk';
 if n<>1 or rev<>9 or (p#>>'{stockProducts,1,quantity}')::numeric<>4.3 then
   raise exception 'valid multiplied option deduction did not commit exactly';
 end if;
end $option_quantity_valid_guard$;


-- Linked bottle and keg source products must not bypass their container deduction.
update public.restaurant_app_state
set payload=jsonb_set(payload,'{stockProducts}',(payload->'stockProducts')||jsonb_build_array(
  '{"id":"wine-bottle","quantity":10,"bottleVolumeCl":75}'::jsonb,
  '{"id":"wine-glass","quantity":100,"servingVolumeCl":15,"stockSourceBottleProductId":"wine-bottle"}'::jsonb,
  '{"id":"beer-keg","quantity":8,"kegVolumeL":30}'::jsonb,
  '{"id":"beer-pint","quantity":100,"servingVolumeCl":50,"stockSourceKegProductId":"beer-keg"}'::jsonb
),true)
where restaurant_id='20000000-0000-0000-0000-000000000002';

do $linked_bottle_underreport_guard$
declare failed boolean:=false; p jsonb; rev bigint; n integer;
begin
 begin
  perform public.atlas_commit_employee_order(
   '20000000-0000-0000-0000-000000000002','employee_123456','employee_123456','session-12345',
   '{"id":"ticket-bottle-under1","source":"employee-pad","employeeSessionId":"session-12345","tableName":"12","items":[{"lineId":"ticket-bottle-under1-line-1","productId":"wine-glass","quantity":2,"stockDeductions":[]}]}'::jsonb,
   '[]'::jsonb,'[]'::jsonb
  );
 exception when check_violation then failed:=true;
 end;
 if not failed then raise exception 'linked bottle order was accepted without its bottle deduction'; end if;
 select payload,revision into p,rev from public.restaurant_app_state where restaurant_id='20000000-0000-0000-0000-000000000002';
 select count(*) into n from public.atlas_stock_movement_ledger where restaurant_id='20000000-0000-0000-0000-000000000002' and movement_id like 'ticket-bottle-under1%';
 if n<>0 or rev<>9 or (p#>>'{stockProducts,3,quantity}')::numeric<>10 then
   raise exception 'rejected bottle under-report caused stock side effects';
 end if;
end $linked_bottle_underreport_guard$;

select public.atlas_commit_employee_order(
 '20000000-0000-0000-0000-000000000002','employee_123456','employee_123456','session-12345',
 '{"id":"ticket-bottle-valid1","source":"employee-pad","employeeSessionId":"session-12345","tableName":"12","items":[{"lineId":"ticket-bottle-valid1-line-1","productId":"wine-glass","quantity":2,"stockDeductions":[{"lineId":"ticket-bottle-valid1-line-2","productId":"wine-bottle","quantity":0.4}]}]}'::jsonb,
 '[]'::jsonb,
 '[{"movementId":"ticket-bottle-valid1-bottle","productId":"wine-bottle","quantityChange":-0.4,"reason":"order","metadata":{"orderId":"ticket-bottle-valid1","lineId":"ticket-bottle-valid1-line-1"}}]'::jsonb
);
do $linked_bottle_valid_guard$
declare p jsonb; rev bigint;
begin
 select payload,revision into p,rev from public.restaurant_app_state where restaurant_id='20000000-0000-0000-0000-000000000002';
 if (p#>>'{stockProducts,3,quantity}')::numeric<>9.6 or rev<>11 then
   raise exception 'valid linked bottle deduction did not commit exactly';
 end if;
end $linked_bottle_valid_guard$;

do $linked_keg_underreport_guard$
declare failed boolean:=false; p jsonb; rev bigint; n integer;
begin
 begin
  perform public.atlas_commit_employee_order(
   '20000000-0000-0000-0000-000000000002','employee_123456','employee_123456','session-12345',
   '{"id":"ticket-keg-under1","source":"employee-pad","employeeSessionId":"session-12345","tableName":"12","items":[{"lineId":"ticket-keg-under1-line-1","productId":"beer-pint","quantity":2,"stockDeductions":[]}]}'::jsonb,
   '[]'::jsonb,'[]'::jsonb
  );
 exception when check_violation then failed:=true;
 end;
 if not failed then raise exception 'linked keg order was accepted without its keg deduction'; end if;
 select payload,revision into p,rev from public.restaurant_app_state where restaurant_id='20000000-0000-0000-0000-000000000002';
 select count(*) into n from public.atlas_stock_movement_ledger where restaurant_id='20000000-0000-0000-0000-000000000002' and movement_id like 'ticket-keg-under1%';
 if n<>0 or rev<>11 or (p#>>'{stockProducts,5,quantity}')::numeric<>8 then
   raise exception 'rejected keg under-report caused stock side effects';
 end if;
end $linked_keg_underreport_guard$;

select public.atlas_commit_employee_order(
 '20000000-0000-0000-0000-000000000002','employee_123456','employee_123456','session-12345',
 '{"id":"ticket-keg-valid1","source":"employee-pad","employeeSessionId":"session-12345","tableName":"12","items":[{"lineId":"ticket-keg-valid1-line-1","productId":"beer-pint","quantity":2,"stockDeductions":[{"lineId":"ticket-keg-valid1-line-2","productId":"beer-keg","quantity":0.033333}]}]}'::jsonb,
 '[]'::jsonb,
 '[{"movementId":"ticket-keg-valid1-keg","productId":"beer-keg","quantityChange":-0.033333,"reason":"order","metadata":{"orderId":"ticket-keg-valid1","lineId":"ticket-keg-valid1-line-1"}}]'::jsonb
);
do $linked_keg_valid_guard$
declare p jsonb; rev bigint;
begin
 select payload,revision into p,rev from public.restaurant_app_state where restaurant_id='20000000-0000-0000-0000-000000000002';
 if abs((p#>>'{stockProducts,5,quantity}')::numeric-7.966667)>0.000001 or rev<>13 then
   raise exception 'valid linked keg deduction did not commit exactly';
 end if;
end $linked_keg_valid_guard$;


-- PAD cannot change the catalog price of a normal stock product.
update public.restaurant_app_state
set payload=jsonb_set(
  jsonb_set(payload,'{stockProducts,0,price}','2.50'::jsonb,true),
  '{optionGroups,0,options,0,price}','1.50'::jsonb,true
)
where restaurant_id='20000000-0000-0000-0000-000000000002';

do $catalog_product_price_guard$
declare failed boolean:=false; p jsonb; rev bigint; n integer;
begin
 select payload,revision into p,rev from public.restaurant_app_state where restaurant_id='20000000-0000-0000-0000-000000000002';
 begin
  perform public.atlas_commit_employee_order(
   '20000000-0000-0000-0000-000000000002','employee_123456','employee_123456','session-12345',
   '{"id":"ticket-price-product1","source":"employee-pad","employeeSessionId":"session-12345","tableName":"12","items":[{"lineId":"ticket-price-product1-line-1","productId":"coffee","quantity":1,"price":0.01,"stockDeductions":[{"lineId":"ticket-price-product1-line-2","productId":"coffee","quantity":1}]}]}'::jsonb,
   '[]'::jsonb,
   '[{"movementId":"ticket-price-product1-coffee","productId":"coffee","quantityChange":-1,"reason":"order","metadata":{"orderId":"ticket-price-product1","lineId":"ticket-price-product1-line-1"}}]'::jsonb
  );
 exception when check_violation then failed:=true;
 end;
 if not failed then raise exception 'tampered product price was accepted'; end if;
 select payload,revision into p,rev from public.restaurant_app_state where restaurant_id='20000000-0000-0000-0000-000000000002';
 select count(*) into n from public.atlas_stock_movement_ledger where restaurant_id='20000000-0000-0000-0000-000000000002' and movement_id='ticket-price-product1-coffee';
 if n<>0 or (p#>>'{stockProducts,0,quantity}')::numeric<>8 then
   raise exception 'rejected product price tampering caused stock side effects';
 end if;
end $catalog_product_price_guard$;

-- PAD cannot change the surcharge of a configured option.
do $catalog_option_price_guard$
declare failed boolean:=false; p jsonb; n integer;
begin
 begin
  perform public.atlas_commit_employee_order(
   '20000000-0000-0000-0000-000000000002','employee_123456','employee_123456','session-12345',
   '{"id":"ticket-price-option1","source":"employee-pad","employeeSessionId":"session-12345","tableName":"12","items":[{"lineId":"ticket-price-option1-line-1","productId":"service","quantity":1,"price":0,"options":[{"id":"extra-milk","groupId":"extras","stockProductId":"milk","stockQuantity":0.2,"price":99}],"stockDeductions":[{"lineId":"ticket-price-option1-line-2","productId":"milk","quantity":0.2}]}]}'::jsonb,
   '[]'::jsonb,
   '[{"movementId":"ticket-price-option1-milk","productId":"milk","quantityChange":-0.2,"reason":"order","metadata":{"orderId":"ticket-price-option1","lineId":"ticket-price-option1-line-1"}}]'::jsonb
  );
 exception when check_violation then failed:=true;
 end;
 if not failed then raise exception 'tampered option price was accepted'; end if;
 select payload into p from public.restaurant_app_state where restaurant_id='20000000-0000-0000-0000-000000000002';
 select count(*) into n from public.atlas_stock_movement_ledger where restaurant_id='20000000-0000-0000-0000-000000000002' and movement_id='ticket-price-option1-milk';
 if n<>0 or (p#>>'{stockProducts,1,quantity}')::numeric<>4.3 then
   raise exception 'rejected option price tampering caused stock side effects';
 end if;
end $catalog_option_price_guard$;


-- Menu parent and child prices are validated from the saved menu composition.
insert into public.restaurant_app_state(restaurant_id,payload,revision,updated_at)
values ('80000000-0000-0000-0000-000000000008',
'{
 "employeeInvitations":{"employee_123456":{"accessEnabled":true}},
 "employeePadSessionsByEmployee":{"employee_123456":{"activeTables":[{"id":"session-menu1","tableName":"8","items":[],"sentOrders":[]}],"completedOrders":[]}},
 "stockProducts":[{"id":"coffee","name":"Cafe","price":3,"quantity":5}],
 "stockMenus":[{"id":"menu-lunch","name":"Menu midi","price":10,"active":true,"steps":[{"name":"Plat","min":1,"max":1,"products":[{"productId":"coffee","included":false,"supplement":2}]}]}],
 "optionGroups":[],"serviceOrders":[]
}'::jsonb,1,now());

select public.atlas_commit_employee_order(
 '80000000-0000-0000-0000-000000000008','employee_123456','employee_123456','session-menu1',
 '{"id":"ticket-menu-valid1","source":"employee-pad","employeeSessionId":"session-menu1","tableName":"8","items":[{"lineId":"ticket-menu-valid1-line-1","productId":"menu:menu-lunch","menuId":"menu-lunch","menuInstanceId":"menu-instance-1","menuParent":true,"name":"Menu midi","quantity":1,"price":12,"menuBasePrice":10,"menuSupplementTotal":2,"menuSelections":[{"productId":"coffee","name":"Cafe","stepName":"Plat","stepIndex":0,"supplement":2}],"stockDeductions":[]},{"lineId":"ticket-menu-valid1-line-2","productId":"coffee","name":"Cafe","quantity":1,"price":0,"menuChild":true,"menuInstanceId":"menu-instance-1","menuParentLineId":"ticket-menu-valid1-line-1","menuStep":"Plat","menuStepIndex":0,"menuSupplement":2,"stockDeductions":[{"productId":"coffee","quantity":1}]}]}'::jsonb,
 '[]'::jsonb,
 '[{"movementId":"ticket-menu-valid1-coffee","productId":"coffee","quantityChange":-1,"reason":"order","metadata":{"orderId":"ticket-menu-valid1","lineId":"ticket-menu-valid1-line-2"}}]'::jsonb
);
do $menu_valid_price_guard$
declare p jsonb;
begin
 select payload into p from public.restaurant_app_state where restaurant_id='80000000-0000-0000-0000-000000000008';
 if (p#>>'{stockProducts,0,quantity}')::numeric<>4 then raise exception 'valid menu child stock was not deducted'; end if;
 if jsonb_array_length(p->'serviceOrders')<>1 then raise exception 'valid menu order not persisted'; end if;
end $menu_valid_price_guard$;

-- Remaining menu selections may be sent in a later ticket, linked to the
-- parent menu already committed for this same table session.
select public.atlas_commit_employee_order(
 '80000000-0000-0000-0000-000000000008','employee_123456','employee_123456','session-menu1',
 '{"id":"ticket-menu-valid2","source":"employee-pad","employeeSessionId":"session-menu1","tableName":"8","items":[{"lineId":"ticket-menu-valid2-line-1","productId":"coffee","name":"Cafe","quantity":1,"price":0,"menuChild":true,"menuInstanceId":"menu-instance-1","menuParentLineId":"ticket-menu-valid1-line-1","menuStep":"Plat","menuStepIndex":0,"stockDeductions":[{"productId":"coffee","quantity":1}]}]}'::jsonb,
 '[]'::jsonb,
 '[{"movementId":"ticket-menu-valid2-coffee","productId":"coffee","quantityChange":-1,"reason":"order","metadata":{"orderId":"ticket-menu-valid2","lineId":"ticket-menu-valid2-line-1"}}]'::jsonb
);
do $menu_later_partial_dispatch_guard$
declare p jsonb;
begin
 select payload into p from public.restaurant_app_state where restaurant_id='80000000-0000-0000-0000-000000000008';
 if (p#>>'{stockProducts,0,quantity}')::numeric<>3 then raise exception 'later partial menu dispatch did not deduct stock'; end if;
 if jsonb_array_length(p->'serviceOrders')<>2 then raise exception 'later partial menu dispatch was not persisted'; end if;
end $menu_later_partial_dispatch_guard$;

do $menu_supplement_tamper_guard$
declare failed boolean:=false; p jsonb; rev bigint; n integer;
begin
 begin
  perform public.atlas_commit_employee_order(
   '80000000-0000-0000-0000-000000000008','employee_123456','employee_123456','session-menu1',
   '{"id":"ticket-menu-tamper1","source":"employee-pad","employeeSessionId":"session-menu1","tableName":"8","items":[{"lineId":"ticket-menu-tamper1-line-1","productId":"menu:menu-lunch","menuId":"menu-lunch","menuParent":true,"name":"Menu midi","quantity":1,"price":19,"menuBasePrice":10,"menuSupplementTotal":9,"menuSelections":[{"lineId":"ticket-menu-tamper1-line-2","productId":"coffee","name":"Cafe","stepName":"Plat","stepIndex":0,"supplement":9}],"stockDeductions":[]},{"lineId":"ticket-menu-tamper1-line-3","productId":"coffee","name":"Cafe","quantity":1,"price":0,"menuChild":true,"menuStep":"Plat","menuStepIndex":0,"menuSupplement":9,"stockDeductions":[{"lineId":"ticket-menu-tamper1-line-4","productId":"coffee","quantity":1}]}]}'::jsonb,
   '[]'::jsonb,
   '[{"movementId":"ticket-menu-tamper1-coffee","productId":"coffee","quantityChange":-1,"reason":"order","metadata":{"orderId":"ticket-menu-tamper1","lineId":"ticket-menu-tamper1-line-2"}}]'::jsonb
  );
 exception when check_violation then failed:=true;
 end;
 if not failed then raise exception 'tampered menu supplement was accepted'; end if;
 select payload,revision into p,rev from public.restaurant_app_state where restaurant_id='80000000-0000-0000-0000-000000000008';
 select count(*) into n from public.atlas_stock_movement_ledger where restaurant_id='80000000-0000-0000-0000-000000000008' and movement_id='ticket-menu-tamper1-coffee';
 if n<>0 or (p#>>'{stockProducts,0,quantity}')::numeric<>3 then
   raise exception 'rejected menu supplement tampering caused stock side effects';
 end if;
end $menu_supplement_tamper_guard$;


do $orphan_menu_child_guard$
declare failed boolean:=false; p jsonb; n integer;
begin
 begin
  perform public.atlas_commit_employee_order(
   '80000000-0000-0000-0000-000000000008','employee_123456','employee_123456','session-menu1',
   '{"id":"ticket-menu-orphan1","source":"employee-pad","employeeSessionId":"session-menu1","tableName":"8","items":[{"lineId":"ticket-menu-orphan1-line-1","productId":"coffee","name":"Cafe","quantity":1,"price":0,"menuChild":true,"menuInstanceId":"menu-instance-1","menuParentLineId":"fake-parent-line","menuName":"Menu midi","menuStep":"Plat","menuStepIndex":0,"stockDeductions":[{"lineId":"ticket-menu-orphan1-line-2","productId":"coffee","quantity":1}]}]}'::jsonb,
   '[]'::jsonb,
   '[{"movementId":"ticket-menu-orphan1-coffee","productId":"coffee","quantityChange":-1,"reason":"order","metadata":{"orderId":"ticket-menu-orphan1","lineId":"ticket-menu-orphan1-line-2"}}]'::jsonb
  );
 exception when check_violation then failed:=true;
 end;
 if not failed then raise exception 'orphan menu child was accepted'; end if;
 select payload into p from public.restaurant_app_state where restaurant_id='80000000-0000-0000-0000-000000000008';
 select count(*) into n from public.atlas_stock_movement_ledger where restaurant_id='80000000-0000-0000-0000-000000000008' and movement_id='ticket-menu-orphan1-coffee';
 if n<>0 or (p#>>'{stockProducts,0,quantity}')::numeric<>3 then
   raise exception 'orphan menu child rejection caused stock side effects';
 end if;
end $orphan_menu_child_guard$;

rollback;
