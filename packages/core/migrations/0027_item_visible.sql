-- Which items a transaction may see (#105, section 4). Items belong to the
-- organization, and today every member sees every item. Restricted mode
-- (#107) will let a member see only the items of the workspaces they can
-- open and those shared with them. The policies of `core.items` and
-- `core.item_history` already call the two functions below, so restricted
-- mode changes only these functions (and adds its setting and table); it
-- moves no rows and changes no policy and no caller. They come before the
-- policies that name them.
--
-- `core.item_scope()` is what the transaction may see of items, computed
-- once per statement: the policies pass it through a scalar subquery, which
-- PostgreSQL runs as an InitPlan, never once per row, as for
-- `core.visible_workspaces()` (module contract, section 20). While every
-- member sees every item it is null and nothing reads it. Restricted mode
-- gives it a body that reads what the transaction may see, such as
-- `core.visible_workspaces()` and the shares; that body is
-- `PARALLEL UNSAFE`, as `core.visible_workspaces()` is, because it changes a
-- setting while it runs. This one is `PARALLEL SAFE`, so the item list keeps
-- the plans it has without it, parallel ones included.
CREATE FUNCTION "core"."item_scope"() RETURNS uuid[]
LANGUAGE sql STABLE PARALLEL SAFE
AS $$ SELECT NULL::uuid[] $$;--> statement-breakpoint

-- `core.item_visible(item_id, workspace_id, scope)` decides one row of an
-- item or of its history: the item's id, so shares can be checked later;
-- its home workspace, which every history row carries too; and the scope
-- above.
-- While every member sees every item it is `true`. It is one `LANGUAGE sql`
-- expression marked `STABLE`, without `SECURITY DEFINER` or a `SET`
-- clause, and not `STRICT`, so PostgreSQL inlines it into the policy, folds
-- the constant away and drops the unused scope with its subquery: the item
-- list runs the same plan as with the organization test alone. A body that
-- uses the scope once, such as `workspace_id = any (scope)`, is inlined
-- too, and the subquery stays an InitPlan.
CREATE FUNCTION "core"."item_visible"(item_id uuid, workspace_id uuid, scope uuid[])
RETURNS boolean
LANGUAGE sql STABLE PARALLEL SAFE
AS $$ SELECT true $$;
