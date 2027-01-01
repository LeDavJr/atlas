DROP POLICY IF EXISTS "Owners can read Alia usage" ON public.atlas_intelligence_usage;
CREATE POLICY "Owners can read Alia usage"
ON public.atlas_intelligence_usage
FOR SELECT
TO authenticated
USING (
  EXISTS (
    SELECT 1
    FROM public.restaurant_members rm
    WHERE rm.restaurant_id = atlas_intelligence_usage.restaurant_id
      AND rm.user_id = (SELECT auth.uid())
      AND rm.status = 'active'
      AND rm.roles @> ARRAY['owner']::text[]
  )
);