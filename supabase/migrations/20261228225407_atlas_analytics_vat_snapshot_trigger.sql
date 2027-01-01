-- Preserve the VAT rate that applied when each normalized sale line was created.
create or replace function private.snapshot_service_order_item_vat()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_legacy_id text;
  v_rate numeric;
begin
  if tg_op='UPDATE' and new.product_id is distinct from old.product_id then
    new.vat_rate_snapshot := null;
    new.vat_amount_snapshot := null;
    new.tax_snapshot_at := null;
  elsif tg_op='UPDATE' and new.vat_rate_snapshot is not null then
    new.vat_amount_snapshot := round(
      greatest(0,new.quantity*new.unit_price-coalesce(new.discount_amount_snapshot,0))
      * new.vat_rate_snapshot/(100+new.vat_rate_snapshot),2
    );
    return new;
  end if;

  if new.vat_rate_snapshot is not null or new.product_id is null then
    return new;
  end if;

  select sp.legacy_id into v_legacy_id
  from public.stock_products sp
  where sp.id=new.product_id and sp.restaurant_id=new.restaurant_id;

  if v_legacy_id is null then return new; end if;

  select coalesce(
    nullif(product.value->>'vatRate','')::numeric,
    nullif(category.value->>'vatRate','')::numeric,
    nullif(parent_category.value->>'vatRate','')::numeric
  ) into v_rate
  from public.restaurant_app_state app
  cross join lateral jsonb_array_elements(coalesce(app.payload->'stockProducts','[]'::jsonb)) as product(value)
  left join lateral jsonb_array_elements(coalesce(app.payload->'stockCategories','[]'::jsonb)) as category(value)
    on category.value->>'id'=product.value->>'categoryId'
  left join lateral jsonb_array_elements(coalesce(app.payload->'stockCategories','[]'::jsonb)) as parent_category(value)
    on parent_category.value->>'id'=category.value->>'parentCategoryId'
  where app.restaurant_id=new.restaurant_id and product.value->>'id'=v_legacy_id
  limit 1;

  if v_rate is not null and v_rate between 0 and 100 then
    new.vat_rate_snapshot := v_rate;
    new.vat_amount_snapshot := round(
      greatest(0,new.quantity*new.unit_price-coalesce(new.discount_amount_snapshot,0))
      * v_rate/(100+v_rate),2
    );
    new.tax_snapshot_at := now();
  end if;
  return new;
end;
$$;

drop trigger if exists service_order_items_snapshot_vat on public.service_order_items;
create trigger service_order_items_snapshot_vat
before insert or update of product_id,quantity,unit_price,discount_amount_snapshot
on public.service_order_items
for each row execute function private.snapshot_service_order_item_vat();
