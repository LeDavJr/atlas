DO $$
DECLARE
  p record;
  base_name text;
BEGIN
  FOR p IN
    SELECT schemaname, tablename, policyname, qual, with_check
    FROM pg_policies
    WHERE schemaname='public'
      AND cmd='ALL'
      AND policyname IN (
        'employee_profiles_manager_write',
        'floor_plan_rooms_manager_write',
        'floor_plan_table_states_service_write',
        'reservations_staff_write',
        'service_order_items_server_write',
        'service_orders_server_write',
        'stock_areas_manager_write',
        'stock_categories_manager_write',
        'stock_products_manager_write',
        'table_session_items_server_write',
        'table_sessions_server_write'
      )
  LOOP
    base_name := p.tablename || '_member_write';
    EXECUTE format('DROP POLICY %I ON %I.%I',p.policyname,p.schemaname,p.tablename);
    EXECUTE format('CREATE POLICY %I ON %I.%I FOR INSERT TO authenticated WITH CHECK (%s)',
      base_name || '_insert',p.schemaname,p.tablename,p.with_check);
    EXECUTE format('CREATE POLICY %I ON %I.%I FOR UPDATE TO authenticated USING (%s) WITH CHECK (%s)',
      base_name || '_update',p.schemaname,p.tablename,p.qual,p.with_check);
    EXECUTE format('CREATE POLICY %I ON %I.%I FOR DELETE TO authenticated USING (%s)',
      base_name || '_delete',p.schemaname,p.tablename,p.qual);
  END LOOP;
END $$;