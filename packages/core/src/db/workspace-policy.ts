// The startup check of workspace-level tables (module contract, sections 12
// and 20; #105, PR 5). A table with a `workspace_id` column is
// workspace-level, and each of its permissive policies must compare that
// column with the workspaces the transaction may see, in the agreed form:
//
//   workspace_id = any ((select core.visible_workspaces())::uuid[])
//
// The scalar subquery runs once per statement, never once per row. The check
// reads the policy text as PostgreSQL stores it (`pg_policies`), so spacing,
// case and the alias PostgreSQL adds to the subquery do not matter. It checks
// the form is there; it does not prove the rest of the expression cannot
// widen it, which review of the migration still has to.
import type { PoolClient } from "pg";

/** The agreed form, as written in a migration. */
export const WORKSPACE_POLICY_FORM =
  "workspace_id = any ((select core.visible_workspaces())::uuid[])";

/** The agreed form as PostgreSQL prints it back, with any spacing and case. */
const FORM =
  /(^|[^\w."])"?workspace_id"?\s*=\s*any\s*\(\s*\(\s*select\s+"?core"?\s*\.\s*"?visible_workspaces"?\s*\(\s*\)(\s+as\s+"?\w+"?)?\s*\)\s*::\s*uuid\s*\[\s*\]\s*\)/i;

/** Whether a policy expression contains the agreed form. */
export function hasWorkspaceForm(expression: string): boolean {
  return FORM.test(expression);
}

/**
 * Core's own tables with a `workspace_id` column whose policy does not use
 * the form, each for a stated reason. Nothing else is exempt, and a module's
 * table never is.
 *
 * - `parked_job`: the id of the workspace a parked job was queued in, so it
 *   runs there when it is queued again. It is core's bookkeeping, read and
 *   written only by core's job runner, never data of the workspace; the
 *   organization's policy is the right one.
 *
 * `core.workspaces` holds the workspaces themselves (its `id` is the
 * workspace) and so has no `workspace_id` column; its policies call the same
 * functions. `core.workspace_members` uses the form, inside the escape that
 * lets `core.visible_workspaces()` read it.
 */
export const CORE_WORKSPACE_POLICY_EXEMPT: readonly string[] = ["parked_job"];

/** One permissive policy of a table with a `workspace_id` column. */
export interface WorkspaceTablePolicy {
  table: string;
  /** Null when the table has no permissive policy. */
  policy: string | null;
  using: string | null;
  withCheck: string | null;
}

/**
 * The problems of the workspace-level tables of `schema`, one line each,
 * naming the table, from rows as `workspaceTablePolicies` reads them. A
 * table passes when it has a permissive policy and every permissive policy
 * has the form in each expression it has. Restrictive policies only narrow
 * what the permissive ones allow, so they need not have it.
 */
export function workspacePolicyProblems(
  schema: string,
  rows: readonly WorkspaceTablePolicy[],
  exempt: readonly string[] = [],
): string[] {
  const problems: string[] = [];
  const byTable = new Map<string, WorkspaceTablePolicy[]>();
  for (const row of rows) {
    if (exempt.includes(row.table)) continue;
    byTable.set(row.table, [...(byTable.get(row.table) ?? []), row]);
  }
  for (const [table, policies] of byTable) {
    const at = `table "${schema}"."${table}"`;
    const named = policies.filter((row) => row.policy !== null);
    if (named.length === 0) {
      problems.push(
        `${at} has a workspace_id column and no policy with ${WORKSPACE_POLICY_FORM}`,
      );
      continue;
    }
    for (const { policy, using, withCheck } of named) {
      const expressions = [using, withCheck].filter(
        (expression): expression is string => expression !== null,
      );
      if (
        expressions.length === 0 ||
        !expressions.every((expression) => hasWorkspaceForm(expression))
      ) {
        problems.push(
          `${at} has a workspace_id column and its policy "${policy}" lacks ${WORKSPACE_POLICY_FORM}`,
        );
      }
    }
  }
  return problems;
}

/**
 * Every table of `schema` with a `workspace_id` column, with each of its
 * permissive policies (or one row with a null policy when it has none).
 */
export async function workspaceTablePolicies(
  connection: PoolClient,
  schema: string,
): Promise<WorkspaceTablePolicy[]> {
  const { rows } = await connection.query<WorkspaceTablePolicy>(
    `select c.relname as "table",
            p.polname as policy,
            pg_get_expr(p.polqual, p.polrelid) as using,
            pg_get_expr(p.polwithcheck, p.polrelid) as "withCheck"
       from pg_class c
       join pg_namespace n on n.oid = c.relnamespace
       left join pg_policy p on p.polrelid = c.oid and p.polpermissive
      where n.nspname = $1
        and c.relkind in ('r', 'p')
        and not c.relispartition
        and exists (
          select 1 from pg_attribute a
           where a.attrelid = c.oid and a.attname = 'workspace_id'
             and a.attnum > 0 and not a.attisdropped
        )
      order by c.relname, p.polname`,
    [schema],
  );
  return rows;
}
