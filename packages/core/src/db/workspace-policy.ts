// The startup check of workspace-level tables (module contract, sections 12
// and 20; #105, PR 5). A table with a `workspace_id` column is
// workspace-level, and each of its permissive policies must compare that
// column with the workspaces the transaction may see, in the agreed form:
//
//   workspace_id = any ((select core.visible_workspaces())::uuid[])
//
// The scalar subquery runs once per statement, never once per row. The check
// reads the policy text as PostgreSQL prints it back (`pg_get_expr`, with
// the search path fixed so names come out qualified), so spacing, case and
// the alias PostgreSQL adds to the subquery do not matter. The form must be
// one of the conditions joined by AND at the top of the expression, so that
// nothing next to it (an OR, a NOT) can widen what it allows.
import type { PoolClient } from "pg";

/** The agreed form, as written in a migration. */
export const WORKSPACE_POLICY_FORM =
  "workspace_id = any ((select core.visible_workspaces())::uuid[])";

/** The agreed form as PostgreSQL prints it back, with any spacing and case. */
const FORM =
  /^"?workspace_id"?\s*=\s*any\s*\(\s*\(\s*select\s+"?core"?\s*\.\s*"?visible_workspaces"?\s*\(\s*\)(\s+as\s+"?\w+"?)?\s*\)\s*::\s*uuid\s*\[\s*\]\s*\)$/i;

/**
 * The escape the policy of `core.workspace_members` has, so that
 * `core.visible_workspaces()` can read it without calling itself. Accepted
 * in core's own tables only: a module's policy has the form alone.
 */
const VISIBILITY_ESCAPE =
  /^current_setting\(\s*'app\.workspace_visibility'(::text)?\s*,\s*true\s*\)\s*=\s*'on'(::text)?$/i;

/** The index of the parenthesis that closes the one at `open`, or -1. */
function closing(text: string, open: number): number {
  let depth = 0;
  let quote: string | undefined;
  for (let i = open; i < text.length; i += 1) {
    const char = text[i];
    if (quote) {
      if (char === quote) quote = undefined;
    } else if (char === "'" || char === '"') quote = char;
    else if (char === "(") depth += 1;
    else if (char === ")") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** `text` without the parentheses that wrap all of it. */
function unwrap(text: string): string {
  let inner = text.trim();
  while (inner.startsWith("(") && closing(inner, 0) === inner.length - 1) {
    inner = inner.slice(1, -1).trim();
  }
  return inner;
}

/** `text` split where `keyword` (AND or OR) joins its top-level parts. */
function split(text: string, keyword: "and" | "or"): string[] {
  const joiner = new RegExp(`^\\s+${keyword}\\s+`, "i");
  const parts: string[] = [];
  let depth = 0;
  let quote: string | undefined;
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i] ?? "";
    if (quote) {
      if (char === quote) quote = undefined;
    } else if (char === "'" || char === '"') quote = char;
    else if (char === "(") depth += 1;
    else if (char === ")") depth -= 1;
    else if (depth === 0 && /\s/.test(char)) {
      const match = joiner.exec(text.slice(i));
      if (match) {
        parts.push(text.slice(start, i));
        start = i + match[0].length;
        i = start - 1;
      }
    }
  }
  parts.push(text.slice(start));
  return parts.map(unwrap);
}

/** The conditions joined by AND at the top of `expression`, flattened. */
function conjuncts(expression: string): string[] {
  const parts = split(unwrap(expression), "and");
  return parts.length > 1 ? parts.flatMap(conjuncts) : parts;
}

/**
 * Whether a policy expression has the agreed form as one of its top-level
 * AND conditions. With `allowEscape`, as for core's own tables, the form may
 * also stand in an OR with the escape `core.visible_workspaces()` uses.
 */
export function hasWorkspaceForm(
  expression: string,
  { allowEscape = false }: { allowEscape?: boolean } = {},
): boolean {
  return conjuncts(expression).some((condition) => {
    if (FORM.test(condition)) return true;
    if (!allowEscape) return false;
    const either = split(condition, "or");
    return (
      either.length === 2 &&
      either.some((part) => FORM.test(part)) &&
      either.some((part) => VISIBILITY_ESCAPE.test(part))
    );
  });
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
 * - `items` and `item_history`: an item's home workspace (#105, section
 *   4), which its history rows carry too. Items belong to the
 *   organization, not to a workspace; who sees one is decided by
 *   `core.item_visible()` in their policies, once per statement through
 *   `core.item_scope()`, and today every member sees every item.
 * - `notifications`: the workspace an inbox row is about (#105, step 9).
 *   The row belongs to its recipient, who keeps it after losing access to
 *   that workspace; the inbox then names no workspace (`workspaceHidden`).
 *   Delivery already left out everyone who could not open it.
 * - `notification_summary_items`: the workspace a notification that waits for
 *   a summary is about (#202). Like an inbox row, it belongs to its
 *   recipient; the summary leaves out what they can no longer open.
 * - `invitation`: the workspace a person joins on acceptance. An
 *   invitation is the organization's, read and written only by those who
 *   manage its members, before the person belongs to any workspace.
 *
 * `core.workspaces` holds the workspaces themselves (its `id` is the
 * workspace) and so has no `workspace_id` column; its policies call the same
 * functions. `core.workspace_members` uses the form in an OR with the escape
 * that lets `core.visible_workspaces()` read it (`allowEscape`).
 */
export const CORE_WORKSPACE_POLICY_EXEMPT: readonly string[] = [
  "parked_job",
  "items",
  "item_history",
  "notifications",
  "notification_summary_items",
  "invitation",
];

/** What core allows its own tables and never a module's. */
export interface CoreAllowances {
  /** Tables left out of the check. */
  exempt?: readonly string[];
  /** Whether the form may stand in an OR with the visibility escape. */
  allowEscape?: boolean;
}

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
 * has the form, as a top-level AND condition, in each expression it has.
 * Restrictive policies only narrow what the permissive ones allow, so they
 * need not have it.
 */
export function workspacePolicyProblems(
  schema: string,
  rows: readonly WorkspaceTablePolicy[],
  { exempt = [], allowEscape = false }: CoreAllowances = {},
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
        !expressions.every((expression) =>
          hasWorkspaceForm(expression, { allowEscape }),
        )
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
 * Every table of `schema` with a `workspace_id` column, partitions included
 * (a partition queried directly applies its own policies, not its
 * parent's), with each of its permissive policies, or one row with a null
 * policy when it has none. The search path is fixed for the read, so
 * PostgreSQL prints `core.visible_workspaces()` with its schema whatever the
 * connection's own search path is.
 */
export async function workspaceTablePolicies(
  connection: PoolClient,
  schema: string,
): Promise<WorkspaceTablePolicy[]> {
  await connection.query("begin");
  try {
    await connection.query("set local search_path = pg_catalog");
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
          and exists (
            select 1 from pg_attribute a
             where a.attrelid = c.oid and a.attname = 'workspace_id'
               and a.attnum > 0 and not a.attisdropped
          )
        order by c.relname, p.polname`,
      [schema],
    );
    await connection.query("commit");
    return rows;
  } catch (error) {
    await connection.query("rollback").catch(() => undefined);
    throw error;
  }
}
