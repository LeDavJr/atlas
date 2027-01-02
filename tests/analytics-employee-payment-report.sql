begin;
insert into public.restaurant_app_state(restaurant_id,payload,revision,updated_at)
values (
  '93000000-0000-0000-0000-000000000009',
  '{"employeePadSessionsByEmployee":{"owner_123456":{"activeTables":[{"id":"session-analytics-1","tableName":"1","paymentData":{"transactions":[{"id":"pay-analytics-1","method":"card","methodLabel":"Carte bancaire","amountCents":10000,"tipCents":2000,"createdAt":"2027-01-02T10:00:00Z","employeeName":"Alice"}]}}],"completedOrders":[]}}}'::jsonb,
  1,now()
);

do $$
declare report jsonb;
begin
  if not (select prosecdef from pg_proc where oid='public.atlas_analytics_get_cash_report(uuid,timestamptz,timestamptz)'::regprocedure) then
    raise exception 'cash report must run with permission-checked definer rights';
  end if;
  if not (select prosecdef from pg_proc where oid='public.atlas_analytics_get_payments_by_employee(uuid,timestamptz,timestamptz,integer)'::regprocedure) then
    raise exception 'employee payment report must run with permission-checked definer rights';
  end if;
end $$;

select set_config('request.jwt.claim.sub','93000000-0000-0000-0000-000000000002',true);
select set_config('request.jwt.claim.test_cash','true',true);
set local role authenticated;

do $$
declare report jsonb;
begin
  report:=public.atlas_analytics_get_payments_by_employee(
    '93000000-0000-0000-0000-000000000009',
    '2027-01-02T00:00:00Z','2027-01-03T00:00:00Z',100
  );
  if (report#>>'{rows,0,amount_cents}')::bigint<>10000 then
    raise exception 'employee payment report must retain payment amount excluding tips';
  end if;
  if (report#>>'{rows,0,tip_cents}')::bigint<>2000 then
    raise exception 'employee payment report must show card tips separately';
  end if;
  if (report#>>'{rows,0,net_sales_cents}')::bigint<>10000 then
    raise exception 'employee net sales must not subtract tips from the payment amount';
  end if;
  if (report#>>'{rows,0,gross_collected_cents}')::bigint<>12000 then
    raise exception 'employee gross collected must include separately recorded card tips';
  end if;
end $$;

reset role;
rollback;
