// Whether someone can do a step of a running workflow (#173), as SQL.
import { sql } from "drizzle-orm";

/** Whether `userId` is in the team `teamId`, while it is not archived. */
export const inTeam = (orgId: string, teamId: unknown, userId: unknown) =>
  sql`exists (
    select 1 from core.team_member m
      join core.team t
        on t.org_id = m.org_id and t.id = m.team_id and t.archived_at is null
     where m.org_id = ${orgId} and m.team_id = ${teamId}
       and m.user_id = ${userId})`;

/**
 * Whether the holder of a step can still do it, where `o` is the step as the
 * item is at it and `s` the step of the version: a member of its team, or,
 * for a step without one or given by an exception, of the organization.
 */
export const holderActive = (orgId: string) =>
  sql`case when s.team_id is null or o.by_exception
           then exists (
             select 1 from core.membership m
              where m.org_id = o.org_id and m.user_id = o.assignee_id)
           else ${inTeam(orgId, sql`s.team_id`, sql`o.assignee_id`)}
      end`;
