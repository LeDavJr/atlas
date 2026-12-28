-- Resolve VAT from the legacy catalogue by exact product/category snapshot when normalized product IDs are not available yet.
create or replace function private.snapshot_service_order_item_vat()
returns trigger language plpgsql security invoker set search_path = '' as $$
declare
  v_legacy_id text;
  v_rate numeric;
  v_match_count integer := 0;
begin
  if tg_op='UPDATE' and new.product_id is distinct from old.product_id then
    new.vat_rate_snapshot := null; new.vat_amount_snapshot := null; new.tax_snapshot_at := null;
  elsif tg_op='UPDATE' and new.vat_rate_snapshot is not null then
    new.vat_amount_snapshot := round(greatest(0,new.quantity*new.unit_price-coalesce(new.discount_amount_snapshot,0))
      * new.vat_rate_snapshot/(100+new.vat_rate_snapshot),2);
    return new;
  end if;
  if new.vat_rate_snapshot is not null then return new; end if;

  if new.product_id is not null then
    select sp.legacy_id into v_legacy_id from public.stock_products sp
    where sp.id=new.product_id and sp.restaurant_id=new.restaurant_id;
  end if;

  if v_legacy_id is not null then
    select coalesce(nullif(product.value->>'vatRate','')::numeric,
      nullif(category.value->>'vatRate','')::numeric,
      nullif(parent_category.value->>'vatRate','')::numeric)
    into v_rate
    from public.restaurant_app_state app
    cross join lateral jsonb_array_elements(coalesce(app.payload->'stockProducts','[]'::jsonb)) as product(value)
    left join lateral jsonb_array_elements(coalesce(app.payload->'stockCategories','[]'::jsonb)) as category(value)
      on category.value->>'id'=product.value->>'categoryId'
    left join lateral jsonb_array_elements(coalesce(app.payload->'stockCategories','[]'::jsonb)) as parent_category(value)
      on parent_category.value->>'id'=category.value->>'parentCategoryId'
    where app.restaurant_id=new.restaurant_id and product.value->>'id'=v_legacy_id limit 1;
  else
    select count(*)::integer,max(coalesce(nullif(product.value->>'vatRate','')::numeric,
      nullif(category.value->>'vatRate','')::numeric,
      nullif(parent_category.value->>'vatRate','')::numeric))
    into v_match_count,v_rate
    from public.restaurant_app_state app
    cross join lateral jsonb_array_elements(coalesce(app.payload->'stockProducts','[]'::jsonb)) as product(value)
    left join lateral jsonb_array_elements(coalesce(app.payload->'stockCategories','[]'::jsonb)) as category(value)
      on category.value->>'id'=product.value->>'categoryId'
    left join lateral jsonb_array_elements(coalesce(app.payload->'stockCategories','[]'::jsonb)) as parent_category(value)
      on parent_category.value->>'id'=category.value->>'parentCategoryId'
    where app.restaurant_id=new.restaurant_id
      and lower(coalesce(product.value->>'name',''))=lower(coalesce(new.name_snapshot,''))
      and (new.category_name_snapshot is null or lower(coalesce(category.value->>'name',''))=lower(new.category_name_snapshot));
    if v_match_count <> 1 then v_rate := null; end if;
  end if;

  if v_rate is not null and v_rate between 0 and 100 then
    new.vat_rate_snapshot := v_rate;
    new.vat_amount_snapshot := round(greatest(0,new.quantity*new.unit_price-coalesce(new.discount_amount_snapshot,0))
      * v_rate/(100+v_rate),2);
    new.tax_snapshot_at := now();
  end if;
  return new;
end;
$$;
