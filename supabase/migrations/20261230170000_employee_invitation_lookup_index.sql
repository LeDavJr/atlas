-- Speed up employee PAD invitation lookup without scanning every restaurant state row.
CREATE INDEX IF NOT EXISTS restaurant_app_state_employee_invitations_gin_idx
  ON public.restaurant_app_state
  USING gin ((payload->'employeeInvitations') jsonb_path_ops);
