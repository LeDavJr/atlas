-- Cover composite tenant foreign keys used by order, stock and table-session joins.
CREATE INDEX IF NOT EXISTS service_order_items_order_restaurant_idx
  ON public.service_order_items (order_id, restaurant_id);

CREATE INDEX IF NOT EXISTS stock_movements_product_restaurant_tenant_idx
  ON public.stock_movements (product_id, restaurant_id);

CREATE INDEX IF NOT EXISTS table_session_items_session_restaurant_idx
  ON public.table_session_items (table_session_id, restaurant_id);
