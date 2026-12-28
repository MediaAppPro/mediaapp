-- The view of items that modules may join in their own queries (module
-- contract, section 11; #172). It runs with the reader's own rights and
-- settings, so the policies of `core.items` apply to whoever reads it.
CREATE VIEW "core"."items_view" WITH (security_invoker = true) AS (select org_id, id, title, description, type_id, programme_id, season, episode, made_from_id, made_from_kind_id, created_by, created_at, updated_at, case when workspace_id = any ((select core.visible_workspaces())::uuid[]) then workspace_id end as home_workspace_id from core.items where trashed_at is null);--> statement-breakpoint
-- PostgreSQL lets a view this simple be written through, which would change an
-- item without its history, events and search document.
REVOKE INSERT, UPDATE, DELETE ON "core"."items_view" FROM CURRENT_USER;
