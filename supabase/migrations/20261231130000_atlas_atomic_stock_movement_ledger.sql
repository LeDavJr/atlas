-- Atomic, idempotent stock movements for the legacy JSONB stock catalogue.
-- This migration is additive. It does not backfill, execute, or deploy anything.
create table if not exists public.atlas_stock_movement_ledger (
  restaurant_id uuid not null,
  movement_id text not null,
  product_id text not null,
  quantity_change numeric(18,6) not null,
  reason text not null,
  source_event_id text,
  employee_id text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  primary key (restaurant_id, movement_id),
  constraint atlas_stock_movement_nonzero check (quantity_change <> 0),
  constraint atlas_stock_movement_metadata_object check (jsonb_typeof(metadata) = 'object')
);

create index if not exists atlas_stock_movement_ledger_product_created_idx
  on public.atlas_stock_movement_ledger (restaurant_id, product_id, created_at desc);

alter table public.atlas_stock_movement_ledger enable row level security;
revoke all on public.atlas_stock_movement_ledger from public, anon, authenticated;
revoke all on public.atlas_stock_movement_ledger from service_role;

create or replace function public.atlas_apply_stock_movements(
  p_restaurant_id uuid,
  p_movements jsonb
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_state public.restaurant_app_state%rowtype;
  v_movement jsonb;
  v_id text;
  v_product_id text;
  v_change numeric;
  v_reason text;
  v_source text;
  v_employee text;
  v_metadata jsonb;
  v_inserted integer;
  v_existing public.atlas_stock_movement_ledger%rowtype;
  v_totals jsonb := '{}'::jsonb;
  v_products jsonb;
  v_product jsonb;
  v_updated_products jsonb := '[]'::jsonb;
  v_total numeric;
  v_current numeric;
  v_product_matches integer;
  v_seen text[] := array[]::text[];
  v_applied text[] := array[]::text[];
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'Service role required' using errcode = '42501';
  end if;
  if p_restaurant_id is null or jsonb_typeof(p_movements) <> 'array'
     or jsonb_array_length(p_movements) < 1 or jsonb_array_length(p_movements) > 200 then
    raise exception 'Invalid stock movement batch' using errcode = '22023';
  end if;

  select * into v_state
  from public.restaurant_app_state
  where restaurant_id = p_restaurant_id
  for update;
  if not found then
    raise exception 'Restaurant state not found' using errcode = 'P0002';
  end if;

  for v_movement in select value from jsonb_array_elements(p_movements)
  loop
    if jsonb_typeof(v_movement) <> 'object' then
      raise exception 'Invalid stock movement' using errcode = '22023';
    end if;
    v_id := btrim(coalesce(v_movement->>'movementId',''));
    v_product_id := btrim(coalesce(v_movement->>'productId',''));
    v_reason := btrim(coalesce(v_movement->>'reason',''));
    v_source := nullif(btrim(coalesce(v_movement->>'sourceEventId','')),'');
    v_employee := nullif(btrim(coalesce(v_movement->>'employeeId','')),'');
    v_metadata := case when jsonb_typeof(v_movement->'metadata')='object' then v_movement->'metadata' else '{}'::jsonb end;
    begin
      v_change := (v_movement->>'quantityChange')::numeric;
    exception when others then
      raise exception 'Invalid stock movement quantity' using errcode = '22023';
    end;
    if v_id = '' or length(v_id)>160 or v_product_id='' or length(v_product_id)>160
       or v_reason='' or length(v_reason)>120 or v_change=0
       or v_change::text in ('NaN','Infinity','-Infinity') then
      raise exception 'Invalid stock movement fields' using errcode = '22023';
    end if;
    if v_id = any(v_seen) then
      raise exception 'Duplicate movement id in batch' using errcode = '22023';
    end if;
    v_seen := array_append(v_seen,v_id);

    insert into public.atlas_stock_movement_ledger
      (restaurant_id,movement_id,product_id,quantity_change,reason,source_event_id,employee_id,metadata)
    values
      (p_restaurant_id,v_id,v_product_id,v_change,v_reason,v_source,v_employee,v_metadata)
    on conflict (restaurant_id,movement_id) do nothing;
    get diagnostics v_inserted = row_count;

    if v_inserted = 0 then
      select * into v_existing
      from public.atlas_stock_movement_ledger
      where restaurant_id=p_restaurant_id and movement_id=v_id;
      if v_existing.product_id is distinct from v_product_id
         or v_existing.quantity_change is distinct from v_change
         or v_existing.reason is distinct from v_reason
         or v_existing.source_event_id is distinct from v_source
         or v_existing.employee_id is distinct from v_employee
         or v_existing.metadata is distinct from v_metadata then
        raise exception 'Movement id reused with different content' using errcode = '23505';
      end if;
    else
      v_applied := array_append(v_applied,v_id);
      v_totals := jsonb_set(
        v_totals,
        array[v_product_id],
        to_jsonb(coalesce((v_totals->>v_product_id)::numeric,0)+v_change),
        true
      );
    end if;
  end loop;

  if v_totals = '{}'::jsonb then
    return jsonb_build_object('ok',true,'revision',v_state.revision,'applied_movement_ids',to_jsonb(v_applied),'updated_products','[]'::jsonb,'replayed',true);
  end if;

  v_products := case when jsonb_typeof(v_state.payload->'stockProducts')='array'
    then v_state.payload->'stockProducts' else '[]'::jsonb end;

  for v_product_id in select key from jsonb_each(v_totals)
  loop
    v_total := (v_totals->>v_product_id)::numeric;
    select count(*) into v_product_matches
    from jsonb_array_elements(v_products)
    where value->>'id'=v_product_id;
    if v_product_matches = 0 then
      raise exception 'Stock product not found: %', v_product_id using errcode = 'P0002';
    elsif v_product_matches > 1 then
      raise exception 'Duplicate stock product id: %', v_product_id using errcode = '22023';
    end if;
    select value into v_product
    from jsonb_array_elements(v_products)
    where value->>'id'=v_product_id
    limit 1;
    begin
      v_current := coalesce(nullif(v_product->>'quantity','')::numeric,0);
    exception when others then
      raise exception 'Invalid current stock quantity for product %', v_product_id using errcode = '22023';
    end;
    if v_current + v_total < 0 then
      raise exception 'Insufficient stock for product %', v_product_id using errcode = '22000';
    end if;
  end loop;

  select coalesce(jsonb_agg(
    case when v_totals ? (value->>'id') then
      jsonb_set(
        jsonb_set(value,'{quantity}',to_jsonb(
          coalesce(nullif(value->>'quantity','')::numeric,0)+(v_totals->>(value->>'id'))::numeric
        ),true),
        '{updatedAt}',to_jsonb(now()::text),true
      )
    else value end
  ),'[]'::jsonb)
  into v_updated_products
  from jsonb_array_elements(v_products);

  update public.restaurant_app_state
  set payload=jsonb_set(v_state.payload,'{stockProducts}',v_updated_products,true),
      revision=v_state.revision+1,
      updated_at=now()
  where restaurant_id=p_restaurant_id;

  return jsonb_build_object(
    'ok',true,
    'revision',v_state.revision+1,
    'applied_movement_ids',to_jsonb(v_applied),
    'updated_products',(
      select coalesce(jsonb_agg(jsonb_build_object('id',value->>'id','quantity',value->'quantity')),'[]'::jsonb)
      from jsonb_array_elements(v_updated_products) value
      where v_totals ? (value->>'id')
    )
  );
end;
$$;

revoke all on function public.atlas_apply_stock_movements(uuid,jsonb) from public, anon, authenticated;
grant execute on function public.atlas_apply_stock_movements(uuid,jsonb) to service_role;
