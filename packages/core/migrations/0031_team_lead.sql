-- Whether `app.user_id` is a lead of team `team` in the organization in
-- `app.org_id` (#103). The write policies of `core.team_member` ask it, so
-- a lead may add and remove ordinary members of their own team, and nobody
-- but owners, admins and core may set a lead flag. It comes before the
-- tables because their policies name it.
--
-- It reads `core.team_member`, whose Row-Level Security is forced, so its
-- policies apply here too. Today only the write policies call this
-- function and this read is a SELECT, so it cannot call itself; the guard
-- keeps it that way whatever policy calls it later, with the pattern of
-- `core.visible_workspaces()`: while it reads, it sets
-- `app.team_lead_check`, and a call from inside that read answers false
-- instead of reading again. The search path is fixed and every name is
-- qualified.
CREATE FUNCTION "core"."leads_team"("team" uuid) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  org uuid := nullif(current_setting('app.org_id', true), '')::uuid;
  person uuid := nullif(current_setting('app.user_id', true), '')::uuid;
  inside text := current_setting('app.team_lead_check', true);
  leads boolean;
BEGIN
  IF inside = 'on' OR org IS NULL OR person IS NULL OR "team" IS NULL THEN
    RETURN false;
  END IF;
  PERFORM set_config('app.team_lead_check', 'on', true);
  SELECT EXISTS (
    SELECT 1 FROM "core"."team_member" m
    WHERE m."org_id" = org AND m."team_id" = "team"
      AND m."user_id" = person AND m."is_lead"
  ) INTO leads;
  PERFORM set_config('app.team_lead_check', coalesce(inside, ''), true);
  RETURN leads;
END
$$;
