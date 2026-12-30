\set ON_ERROR_STOP on
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;
CREATE SCHEMA auth;
CREATE SCHEMA private;
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
  SELECT COALESCE(current_setting('request.jwt.claim.role', true), current_user)
$$;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
CREATE TABLE public.restaurants (id uuid PRIMARY KEY, created_by uuid NOT NULL);
CREATE TABLE public.restaurant_members (
  id uuid PRIMARY KEY,
  restaurant_id uuid NOT NULL REFERENCES public.restaurants(id),
  user_id uuid NOT NULL,
  roles text[] NOT NULL DEFAULT ARRAY['server']::text[],
  status text NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE FUNCTION private.has_restaurant_role(p_restaurant_id uuid, p_roles text[])
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.restaurant_members rm
    WHERE rm.restaurant_id = p_restaurant_id AND rm.user_id = auth.uid()
      AND rm.status = 'active' AND rm.roles && p_roles
  )
$$;
ALTER TABLE public.restaurant_members ENABLE ROW LEVEL SECURITY;
CREATE POLICY restaurant_members_insert_owner ON public.restaurant_members
FOR INSERT TO authenticated WITH CHECK (
  private.has_restaurant_role(restaurant_id, ARRAY['owner']::text[])
);
CREATE POLICY restaurant_members_delete_manager ON public.restaurant_members
FOR DELETE TO authenticated USING (
  private.has_restaurant_role(restaurant_id, ARRAY['owner','manager']::text[])
);
CREATE POLICY restaurant_members_update_manager ON public.restaurant_members
FOR UPDATE TO authenticated USING (
  private.has_restaurant_role(restaurant_id, ARRAY['owner','manager']::text[])
) WITH CHECK (
  private.has_restaurant_role(restaurant_id, ARRAY['owner']::text[])
  OR (private.has_restaurant_role(restaurant_id, ARRAY['manager']::text[])
      AND roles <@ ARRAY['manager','server','bar','kitchen']::text[])
);
GRANT USAGE ON SCHEMA public, private, auth TO authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.restaurant_members TO authenticated, service_role;
GRANT SELECT ON public.restaurants TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION auth.role(), auth.uid(), private.has_restaurant_role(uuid,text[]) TO authenticated, service_role;

\ir ../supabase/migrations/20261230110000_guard_restaurant_owner_membership.sql

INSERT INTO public.restaurants VALUES
('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','11111111-1111-1111-1111-111111111111');
INSERT INTO public.restaurant_members(id,restaurant_id,user_id,roles,status) VALUES
('10000000-0000-0000-0000-000000000001','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','11111111-1111-1111-1111-111111111111',ARRAY['owner'],'active'),
('10000000-0000-0000-0000-000000000002','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','22222222-2222-2222-2222-222222222222',ARRAY['manager'],'active'),
('10000000-0000-0000-0000-000000000003','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','33333333-3333-3333-3333-333333333333',ARRAY['server'],'active');

-- Manager cannot target owner row through RLS.
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.role','authenticated',false);
SELECT set_config('request.jwt.claim.sub','22222222-2222-2222-2222-222222222222',false);
DELETE FROM public.restaurant_members WHERE user_id='11111111-1111-1111-1111-111111111111';
UPDATE public.restaurant_members SET roles=ARRAY['server']
WHERE user_id='11111111-1111-1111-1111-111111111111';
SELECT private.has_restaurant_role('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', ARRAY['manager']::text[]) AS manager_role_visible;
UPDATE public.restaurant_members SET roles=ARRAY['bar']
WHERE user_id='33333333-3333-3333-3333-333333333333';
SELECT count(*) AS visible_employee_rows FROM public.restaurant_members WHERE user_id='33333333-3333-3333-3333-333333333333';
RESET ROLE;

-- Verify the owner is still intact using the privileged test connection.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.restaurant_members
    WHERE user_id='11111111-1111-1111-1111-111111111111'
      AND roles @> ARRAY['owner']::text[] AND status='active'
  ) THEN
    RAISE EXCEPTION 'FAIL: manager changed or deleted owner membership';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.restaurant_members
    WHERE user_id='33333333-3333-3333-3333-333333333333'
      AND roles @> ARRAY['bar']::text[]
  ) THEN
    RAISE EXCEPTION 'FAIL: manager could not update a normal employee';
  END IF;
END $$;

-- The last active owner cannot demote itself.
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.role','authenticated',false);
SELECT set_config('request.jwt.claim.sub','11111111-1111-1111-1111-111111111111',false);
DO $$
BEGIN
  BEGIN
    UPDATE public.restaurant_members SET roles=ARRAY['manager']
    WHERE user_id='11111111-1111-1111-1111-111111111111';
    RAISE EXCEPTION 'FAIL: last owner demoted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;

-- Once another active owner exists, the first owner may be demoted.
INSERT INTO public.restaurant_members(id,restaurant_id,user_id,roles,status)
VALUES ('10000000-0000-0000-0000-000000000004','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
'44444444-4444-4444-4444-444444444444',ARRAY['owner'],'active');
UPDATE public.restaurant_members SET roles=ARRAY['manager']
WHERE user_id='11111111-1111-1111-1111-111111111111';
RESET ROLE;

-- Service role retains trusted administrative access.
SET ROLE service_role;
SELECT set_config('request.jwt.claim.role','service_role',false);
DELETE FROM public.restaurant_members WHERE user_id='44444444-4444-4444-4444-444444444444';
RESET ROLE;
SELECT 'PASS: owner membership guard scenarios' AS test_result;
