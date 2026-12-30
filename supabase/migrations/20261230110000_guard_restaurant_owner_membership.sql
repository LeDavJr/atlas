-- Protect restaurant ownership from manager-level membership changes.
-- This migration intentionally preserves existing owner/manager workflows for non-owner members.

CREATE OR REPLACE FUNCTION private.guard_restaurant_member_owner()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_restaurant_id uuid;
  v_actor_is_owner boolean := false;
  v_actor_is_manager boolean := false;
  v_other_active_owners integer := 0;
BEGIN
  -- Trusted server-side operations continue to use the service role.
  IF (SELECT auth.role()) = 'service_role' THEN
    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    v_restaurant_id := OLD.restaurant_id;
  ELSE
    v_restaurant_id := NEW.restaurant_id;
  END IF;

  v_actor_is_owner := private.has_restaurant_role(v_restaurant_id, ARRAY['owner']::text[]);
  v_actor_is_manager := private.has_restaurant_role(v_restaurant_id, ARRAY['manager']::text[]);

  IF TG_OP = 'UPDATE' THEN
    -- A membership must never be reassigned to another user or restaurant.
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.restaurant_id IS DISTINCT FROM OLD.restaurant_id
       OR NEW.user_id IS DISTINCT FROM OLD.user_id
       OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
      RAISE EXCEPTION 'Membership identity fields cannot be changed'
        USING ERRCODE = '42501';
    END IF;

    -- Managers may manage team memberships, but never the owner's membership.
    IF OLD.roles @> ARRAY['owner']::text[] AND NOT v_actor_is_owner THEN
      RAISE EXCEPTION 'Only an owner can modify an owner membership'
        USING ERRCODE = '42501';
    END IF;

    -- Keep manager-created or manager-edited memberships within team roles.
    IF v_actor_is_manager AND NOT v_actor_is_owner
       AND NEW.roles @> ARRAY['owner']::text[] THEN
      RAISE EXCEPTION 'Managers cannot grant owner role'
        USING ERRCODE = '42501';
    END IF;

    -- Serialize owner demotions/suspensions on the restaurant row so two
    -- concurrent transactions cannot both remove the final active owner.
    IF OLD.status = 'active'
       AND OLD.roles @> ARRAY['owner']::text[]
       AND (NEW.status <> 'active' OR NOT (NEW.roles @> ARRAY['owner']::text[])) THEN
      PERFORM 1
        FROM public.restaurants AS r
       WHERE r.id = OLD.restaurant_id
       FOR UPDATE;

      SELECT count(*)
        INTO v_other_active_owners
        FROM public.restaurant_members AS rm
       WHERE rm.restaurant_id = OLD.restaurant_id
         AND rm.id <> OLD.id
         AND rm.status = 'active'
         AND rm.roles @> ARRAY['owner']::text[];

      IF v_other_active_owners = 0 THEN
        RAISE EXCEPTION 'A restaurant must retain at least one active owner'
          USING ERRCODE = '42501';
      END IF;
    END IF;

    RETURN NEW;
  ELSIF TG_OP = 'DELETE' THEN
    IF OLD.roles @> ARRAY['owner']::text[] AND NOT v_actor_is_owner THEN
      RAISE EXCEPTION 'Only an owner can delete an owner membership'
        USING ERRCODE = '42501';
    END IF;

    -- Serialize owner deletions on the restaurant row for the same invariant.
    IF OLD.status = 'active' AND OLD.roles @> ARRAY['owner']::text[] THEN
      PERFORM 1
        FROM public.restaurants AS r
       WHERE r.id = OLD.restaurant_id
       FOR UPDATE;

      SELECT count(*)
        INTO v_other_active_owners
        FROM public.restaurant_members AS rm
       WHERE rm.restaurant_id = OLD.restaurant_id
         AND rm.id <> OLD.id
         AND rm.status = 'active'
         AND rm.roles @> ARRAY['owner']::text[];

      IF v_other_active_owners = 0 THEN
        RAISE EXCEPTION 'A restaurant must retain at least one active owner'
          USING ERRCODE = '42501';
      END IF;
    END IF;

    RETURN OLD;
  END IF;

  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION private.guard_restaurant_member_owner() FROM PUBLIC;
REVOKE ALL ON FUNCTION private.guard_restaurant_member_owner() FROM anon;
REVOKE ALL ON FUNCTION private.guard_restaurant_member_owner() FROM authenticated;

DROP TRIGGER IF EXISTS guard_restaurant_member_owner ON public.restaurant_members;
CREATE TRIGGER guard_restaurant_member_owner
BEFORE UPDATE OR DELETE ON public.restaurant_members
FOR EACH ROW
EXECUTE FUNCTION private.guard_restaurant_member_owner();

-- RLS independently prevents managers from targeting owner rows.
DROP POLICY IF EXISTS restaurant_members_delete_manager ON public.restaurant_members;
CREATE POLICY restaurant_members_delete_manager
ON public.restaurant_members
FOR DELETE
TO authenticated
USING (
  private.has_restaurant_role(restaurant_id, ARRAY['owner']::text[])
  OR (
    private.has_restaurant_role(restaurant_id, ARRAY['manager']::text[])
    AND NOT (roles @> ARRAY['owner']::text[])
  )
);

DROP POLICY IF EXISTS restaurant_members_update_manager ON public.restaurant_members;
CREATE POLICY restaurant_members_update_manager
ON public.restaurant_members
FOR UPDATE
TO authenticated
USING (
  private.has_restaurant_role(restaurant_id, ARRAY['owner']::text[])
  OR (
    private.has_restaurant_role(restaurant_id, ARRAY['manager']::text[])
    AND NOT (roles @> ARRAY['owner']::text[])
  )
)
WITH CHECK (
  private.has_restaurant_role(restaurant_id, ARRAY['owner']::text[])
  OR (
    private.has_restaurant_role(restaurant_id, ARRAY['manager']::text[])
    AND roles <@ ARRAY['manager'::text, 'server'::text, 'bar'::text, 'kitchen'::text]
  )
);

COMMENT ON FUNCTION private.guard_restaurant_member_owner() IS
  'Protects owner membership, immutable membership identity, and the last active owner from manager-level or accidental changes.';
