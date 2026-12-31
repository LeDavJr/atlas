\set ON_ERROR_STOP on
begin;
select set_config('request.jwt.claim.role','service_role',true);

insert into public.restaurant_app_state(restaurant_id,payload,revision,updated_at)
values ('10000000-0000-0000-0000-000000000001',
  '{"stockProducts":[{"id":"coffee","quantity":10,"name":"Coffee"},{"id":"milk","quantity":4,"name":"Milk"}],"sentinel":"keep"}'::jsonb,
  1,now());

-- A batch is applied once and both product quantities are authoritative.
select public.atlas_apply_stock_movements(
 '10000000-0000-0000-0000-000000000001',
 '[{"movementId":"order-1-coffee","productId":"coffee","quantityChange":-2,"reason":"order","sourceEventId":"order-1"},
   {"movementId":"order-1-milk","productId":"milk","quantityChange":-1.5,"reason":"order","sourceEventId":"order-1"}]'::jsonb
);
do $$
declare p jsonb; rev bigint;
begin
 select payload,revision into p,rev from public.restaurant_app_state where restaurant_id='10000000-0000-0000-0000-000000000001';
 if (p#>>'{stockProducts,0,quantity}')::numeric <> 8 then raise exception 'coffee deduction failed'; end if;
 if (p#>>'{stockProducts,1,quantity}')::numeric <> 2.5 then raise exception 'milk deduction failed'; end if;
 if p->>'sentinel' <> 'keep' then raise exception 'unrelated payload changed'; end if;
 if rev <> 2 then raise exception 'revision did not increment exactly once'; end if;
end $$;

-- A network retry with the same movement IDs must not deduct again or bump revision.
select public.atlas_apply_stock_movements(
 '10000000-0000-0000-0000-000000000001',
 '[{"movementId":"order-1-coffee","productId":"coffee","quantityChange":-2,"reason":"order","sourceEventId":"order-1"},
   {"movementId":"order-1-milk","productId":"milk","quantityChange":-1.5,"reason":"order","sourceEventId":"order-1"}]'::jsonb
);
do $$
declare p jsonb; rev bigint;
begin
 select payload,revision into p,rev from public.restaurant_app_state where restaurant_id='10000000-0000-0000-0000-000000000001';
 if (p#>>'{stockProducts,0,quantity}')::numeric <> 8 or rev <> 2 then
   raise exception 'idempotent retry changed stock or revision';
 end if;
end $$;

-- A stable inverse movement restores stock once.
select public.atlas_apply_stock_movements(
 '10000000-0000-0000-0000-000000000001',
 '[{"movementId":"order-1-coffee-return","productId":"coffee","quantityChange":2,"reason":"order-cancel","sourceEventId":"order-1"}]'::jsonb
);
do $$
declare p jsonb;
begin
 select payload into p from public.restaurant_app_state where restaurant_id='10000000-0000-0000-0000-000000000001';
 if (p#>>'{stockProducts,0,quantity}')::numeric <> 10 then raise exception 'inverse movement failed'; end if;
end $$;

-- Duplicate product identifiers in the JSON catalogue must fail closed.
do $$
declare failed boolean := false;
begin
  update public.restaurant_app_state
  set payload = jsonb_set(payload,'{stockProducts}',(
    select jsonb_agg(value || case when value->>'id'='coffee' then '{"quantity":10}'::jsonb else '{}'::jsonb end)
    from jsonb_array_elements(payload->'stockProducts') value
  ),true)
  where restaurant_id='10000000-0000-0000-0000-000000000001';
  update public.restaurant_app_state
  set payload = jsonb_set(payload,'{stockProducts}',
    (payload->'stockProducts') || '[{"id":"coffee","quantity":10}]'::jsonb,true)
  where restaurant_id='10000000-0000-0000-0000-000000000001';
  begin
    perform public.atlas_apply_stock_movements(
      '10000000-0000-0000-0000-000000000001',
      '[{"movementId":"duplicate-product-test","productId":"coffee","quantityChange":-1,"reason":"test"}]'::jsonb
    );
  exception when others then failed := true;
  end;
  if not failed then raise exception 'duplicate product identifier was accepted'; end if;
end $$;

-- Insufficient stock must roll back the whole batch and its ledger inserts.
do $$
declare failed boolean := false; p jsonb; rev bigint; ledger_count integer;
begin
 begin
   perform public.atlas_apply_stock_movements(
    '10000000-0000-0000-0000-000000000001',
    '[{"movementId":"batch-fail-coffee","productId":"coffee","quantityChange":-1,"reason":"order"},
      {"movementId":"batch-fail-milk","productId":"milk","quantityChange":-99,"reason":"order"}]'::jsonb
   );
 exception when others then failed := true;
 end;
 if not failed then raise exception 'insufficient stock batch was accepted'; end if;
 select payload,revision into p,rev from public.restaurant_app_state where restaurant_id='10000000-0000-0000-0000-000000000001';
 select count(*) into ledger_count from public.atlas_stock_movement_ledger where restaurant_id='10000000-0000-0000-0000-000000000001' and movement_id like 'batch-fail-%';
 if (p#>>'{stockProducts,0,quantity}')::numeric <> 10 or rev <> 3 or ledger_count <> 0 then
   raise exception 'failed batch partially changed stock, revision, or ledger';
 end if;
end $$;

rollback;
