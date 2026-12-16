// The startup check of workspace-level tables, without a database (#105,
// PR 5). The tests against PostgreSQL are in apps/api.
import {
  hasWorkspaceForm,
  workspacePolicyProblems,
} from "./workspace-policy.ts";

/** How PostgreSQL prints the agreed form back from `pg_policy`. */
const STORED =
  "((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid) AND (workspace_id = ANY (( SELECT core.visible_workspaces() AS visible_workspaces)::uuid[])))";
/** The policy of core.workspace_members, with its escape. */
const ESCAPED =
  "((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid) AND ((current_setting('app.workspace_visibility'::text, true) = 'on'::text) OR (workspace_id = ANY (( SELECT core.visible_workspaces() AS visible_workspaces)::uuid[]))))";
const ORG_ONLY =
  "(org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid)";

describe("the agreed form of a workspace-level policy", () => {
  it("is found as PostgreSQL prints it, and as written", () => {
    expect(hasWorkspaceForm(STORED)).toBe(true);
    expect(
      hasWorkspaceForm(
        "workspace_id = any ((select core.visible_workspaces())::uuid[])",
      ),
    ).toBe(true);
    expect(
      hasWorkspaceForm(
        '"workspace_id" = ANY ((SELECT "core"."visible_workspaces"())::uuid[])',
      ),
    ).toBe(true);
  });

  it("must be a condition joined by AND at the top, so nothing can widen it", () => {
    const form =
      "(workspace_id = ANY (( SELECT core.visible_workspaces() AS visible_workspaces)::uuid[]))";
    expect(hasWorkspaceForm(`(${ORG_ONLY} AND (true AND ${form}))`)).toBe(true);
    expect(hasWorkspaceForm(`(${ORG_ONLY} AND (${form} OR true))`)).toBe(false);
    expect(hasWorkspaceForm(`((${ORG_ONLY} AND ${form}) OR true)`)).toBe(false);
    expect(hasWorkspaceForm(`(${ORG_ONLY} AND (NOT ${form}))`)).toBe(false);
  });

  it("accepts the escape of core.visible_workspaces() in core's tables only", () => {
    expect(hasWorkspaceForm(ESCAPED, { allowEscape: true })).toBe(true);
    expect(hasWorkspaceForm(ESCAPED)).toBe(false);
    expect(
      hasWorkspaceForm(ESCAPED.replace("workspace_visibility", "anything"), {
        allowEscape: true,
      }),
    ).toBe(false);
  });

  it("is not found in a per-row call, another column or another function", () => {
    expect(hasWorkspaceForm(ORG_ONLY)).toBe(false);
    // Called once per row instead of once per statement.
    expect(
      hasWorkspaceForm("(workspace_id = ANY (core.visible_workspaces()))"),
    ).toBe(false);
    expect(
      hasWorkspaceForm(
        "(other_workspace_id = ANY (( SELECT core.visible_workspaces() AS v)::uuid[]))",
      ),
    ).toBe(false);
    expect(
      hasWorkspaceForm(
        "(workspace_id = ANY (( SELECT public.visible_workspaces() AS v)::uuid[]))",
      ),
    ).toBe(false);
  });
});

describe("the problems of workspace-level tables", () => {
  const row = (
    table: string,
    policy: string | null,
    using: string | null,
    withCheck: string | null = using,
  ) => ({ table, policy, using, withCheck });

  it("passes a table whose every permissive policy has the form", () => {
    expect(
      workspacePolicyProblems("boards", [
        row("card", "card_read", STORED, null),
        row("card", "card_write", null, STORED),
      ]),
    ).toEqual([]);
  });

  it("names a table whose policy lacks the form, in using or in with check", () => {
    expect(
      workspacePolicyProblems("boards", [
        row("card", "card_current", ORG_ONLY),
        row("lane", "lane_current", STORED, ORG_ONLY),
        row("note", "note_current", STORED),
      ]),
    ).toEqual([
      'table "boards"."card" has a workspace_id column and its policy "card_current" lacks workspace_id = any ((select core.visible_workspaces())::uuid[])',
      'table "boards"."lane" has a workspace_id column and its policy "lane_current" lacks workspace_id = any ((select core.visible_workspaces())::uuid[])',
    ]);
  });

  it("names a table with the form in one policy and another policy without it", () => {
    // Permissive policies are joined with OR: the second would show every
    // workspace's rows.
    expect(
      workspacePolicyProblems("boards", [
        row("card", "card_current", STORED),
        row("card", "card_everything", ORG_ONLY),
      ]),
    ).toEqual([
      'table "boards"."card" has a workspace_id column and its policy "card_everything" lacks workspace_id = any ((select core.visible_workspaces())::uuid[])',
    ]);
  });

  it("names a table with no permissive policy", () => {
    expect(
      workspacePolicyProblems("boards", [row("card", null, null)]),
    ).toEqual([
      'table "boards"."card" has a workspace_id column and no policy with workspace_id = any ((select core.visible_workspaces())::uuid[])',
    ]);
  });

  it("leaves out only the tables listed as exempt", () => {
    expect(
      workspacePolicyProblems(
        "core",
        [row("parked_job", "parked_job_current", ORG_ONLY)],
        { exempt: ["parked_job"] },
      ),
    ).toEqual([]);
  });
});
