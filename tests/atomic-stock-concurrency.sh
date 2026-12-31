#!/usr/bin/env bash
set -euo pipefail

: "${PGHOST:=localhost}"
: "${PGPORT:=5432}"
: "${PGUSER:=postgres}"
: "${PGDATABASE:=atlas_test}"
: "${PGPASSWORD:=postgres}"
export PGHOST PGPORT PGUSER PGDATABASE PGPASSWORD

for round in $(seq 1 12); do
  suffix=$(printf '%012d' "$round")
  restaurant_id="20000000-0000-0000-0000-${suffix}"
  psql -v ON_ERROR_STOP=1 -q -c "insert into public.restaurant_app_state(restaurant_id,payload,revision) values ('${restaurant_id}', '{\"stockProducts\":[{\"id\":\"shared-product\",\"quantity\":5}]}'::jsonb, 1)"

  (psql -v ON_ERROR_STOP=1 -q -c "set request.jwt.claim.role='service_role'; select public.atlas_apply_stock_movements('${restaurant_id}', '[{\"movementId\":\"round-${round}-a\",\"productId\":\"shared-product\",\"quantityChange\":-4,\"reason\":\"concurrency-test\"}]'::jsonb)" >/tmp/atlas-stock-a-${round}.log 2>&1) &
  pid_a=$!
  (psql -v ON_ERROR_STOP=1 -q -c "set request.jwt.claim.role='service_role'; select public.atlas_apply_stock_movements('${restaurant_id}', '[{\"movementId\":\"round-${round}-b\",\"productId\":\"shared-product\",\"quantityChange\":-3,\"reason\":\"concurrency-test\"}]'::jsonb)" >/tmp/atlas-stock-b-${round}.log 2>&1) &
  pid_b=$!

  status_a=0; wait "$pid_a" || status_a=$?
  status_b=0; wait "$pid_b" || status_b=$?
  if ! { { [ "$status_a" -eq 0 ] && [ "$status_b" -ne 0 ]; } || { [ "$status_a" -ne 0 ] && [ "$status_b" -eq 0 ]; }; }; then
    echo "Expected exactly one successful concurrent deduction in round $round (statuses: $status_a, $status_b)"
    cat "/tmp/atlas-stock-a-${round}.log" "/tmp/atlas-stock-b-${round}.log"
    exit 1
  fi

  psql -v ON_ERROR_STOP=1 -q <<SQL
do \$\$
declare
  q numeric;
  n integer;
begin
  select (payload#>>'{stockProducts,0,quantity}')::numeric
    into q
    from public.restaurant_app_state
    where restaurant_id=''${restaurant_id}'';
  select count(*) into n
    from public.atlas_stock_movement_ledger
    where restaurant_id=''${restaurant_id}'';
  if q not in (1,2) or n <> 1 then
    raise exception 'concurrent stock invariant failed: quantity %, ledger %', q, n;
  end if;
end
\$\$;
SQL
done

echo "12 concurrent two-PAD stock races passed."
