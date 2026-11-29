-- ============================================================================
-- CleanVillage - Additive Security Migration: Restrict Profiles SELECT RLS
--                & Provide Sanitized Public Leaderboard RPC
-- Migration: 20261128000005_secure_profiles_leaderboard_rls.sql
-- ============================================================================
-- Purpose:
-- 1. Replaces the `public.profiles` SELECT policy so authenticated users can
--    only read their own profile (`id = auth.uid()`) or all profiles when
--    `public.get_my_role() = 'authority'`, preventing direct PostgREST queries
--    from reading other users' private contact fields (`email`, `mobile`,
--    `household_area`, etc.) via `opt_in_leaderboard = true`.
-- 2. Creates `public.get_public_leaderboard()` as a `SECURITY DEFINER` SQL
--    function (`SET search_path = ''`) that exposes ONLY the 6 non-sensitive
--    leaderboard columns (`id`, `full_name`, `village`, `state_name`,
--    `district_name`, `green_points`) for opted-in citizen accounts
--    (`role = 'citizen' AND opt_in_leaderboard = true`).
-- ============================================================================

-- 1. Restrict public.profiles SELECT policy strictly to own profile or authority
DROP POLICY IF EXISTS "Users can view own profile or authority views all" ON public.profiles;
CREATE POLICY "Users can view own profile or authority views all"
  ON public.profiles FOR SELECT
  TO authenticated
  USING (
    id = auth.uid()
    OR public.get_my_role() = 'authority'
  );

-- 2. Sanitized Community Leaderboard RPC (exposes only non-sensitive columns)
CREATE OR REPLACE FUNCTION public.get_public_leaderboard()
RETURNS TABLE (
  id UUID,
  full_name TEXT,
  village TEXT,
  state_name TEXT,
  district_name TEXT,
  green_points INTEGER
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT
    p.id,
    p.full_name,
    p.village,
    p.state_name,
    p.district_name,
    p.green_points
  FROM public.profiles p
  WHERE p.role = 'citizen'
    AND p.opt_in_leaderboard = true
  ORDER BY p.green_points DESC, p.created_at ASC;
$$;

REVOKE ALL ON FUNCTION public.get_public_leaderboard() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_public_leaderboard() TO anon, authenticated;
