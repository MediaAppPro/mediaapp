// The `teams` capability (module contract, section 21): core declares and
// provides it, always present. It only reads. Reads are open to an event
// handler or a job with no user; a user needs `teams.read`, which every
// member holds. Never called inside `ctx.db.tx`.
import {
  type MemberTeam,
  TEAM_PERMISSIONS,
  type Team,
  type TeamMember,
  type Teams,
  type TeamsFound,
  id as idSchema,
  teamFilter,
  teamIds,
} from "@mediaapp/shared";
import { type SQL, and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Transaction } from "../db/client.ts";
import { team, teamMember } from "../db/schema.ts";
import { denied, parseInput } from "../items/common.ts";
import { nameKey } from "../items/catalog.ts";
import type { ModuleContext } from "../modules/manifest.ts";
import { currentTransaction } from "../modules/outbox.ts";

type TeamRow = typeof team.$inferSelect;

function toTeam(row: TeamRow): Team {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    archivedAt: row.archivedAt?.toISOString() ?? null,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function checkRead(ctx: ModuleContext): Promise<void> {
  if (currentTransaction(ctx.org.id)) {
    throw new Error(
      "teams must not be called inside ctx.db.tx; call it before or after the transaction",
    );
  }
  if (ctx.user && !(await ctx.can(TEAM_PERMISSIONS.read))) throw denied();
}

function read<T>(
  ctx: ModuleContext,
  work: (tx: Transaction) => Promise<T>,
): Promise<T> {
  return checkRead(ctx).then(() => ctx.db.tx(work));
}

export function createTeamsCapability(ctx: ModuleContext): Teams {
  const orgId = ctx.org.id;
  return {
    async get(input): Promise<TeamsFound> {
      const ids = [
        ...new Set(parseInput(teamIds, input).map((id) => id.toLowerCase())),
      ];
      const rows = await read(ctx, (tx) =>
        tx
          .select()
          .from(team)
          .where(and(eq(team.orgId, orgId), inArray(team.id, ids))),
      );
      const found = new Map(rows.map((row) => [row.id, row]));
      return {
        teams: ids.flatMap((id) => {
          const row = found.get(id);
          return row ? [toTeam(row)] : [];
        }),
        missing: ids.filter((id) => !found.has(id)),
      };
    },

    async list(input = {}): Promise<Team[]> {
      const filter = parseInput(teamFilter, input);
      const conditions: SQL[] = [eq(team.orgId, orgId)];
      if (!filter.includeArchived) conditions.push(isNull(team.archivedAt));
      if (filter.name?.trim()) {
        conditions.push(
          sql`position(${nameKey(filter.name)} in ${team.nameKey}) > 0`,
        );
      }
      if (filter.workspace !== undefined) {
        // A workspace-level table: a user sees only the rows of workspaces
        // they can open; a handler or job sees them all.
        conditions.push(
          sql`exists (select 1 from core.team_workspace w
                       where w.org_id = ${team.orgId} and w.team_id = ${team.id}
                         and w.workspace_id = ${filter.workspace})`,
        );
      }
      const rows = await read(ctx, (tx) =>
        tx
          .select()
          .from(team)
          .where(and(...conditions))
          .orderBy(team.nameKey, team.id),
      );
      return rows.map(toTeam);
    },

    async members(teamIdInput): Promise<TeamMember[] | null> {
      const teamId = parseInput(idSchema, teamIdInput);
      return read(ctx, async (tx) => {
        const [exists] = await tx
          .select({ id: team.id })
          .from(team)
          .where(and(eq(team.orgId, orgId), eq(team.id, teamId)));
        if (!exists) return null;
        const rows = await tx
          .select({
            userId: teamMember.userId,
            isLead: teamMember.isLead,
            addedAt: teamMember.addedAt,
          })
          .from(teamMember)
          .where(
            and(eq(teamMember.orgId, orgId), eq(teamMember.teamId, teamId)),
          )
          .orderBy(
            sql`${teamMember.isLead} desc`,
            teamMember.addedAt,
            teamMember.userId,
          );
        return rows.map((row) => ({
          ...row,
          addedAt: row.addedAt.toISOString(),
        }));
      });
    },

    async teamsOf(userIdInput): Promise<MemberTeam[]> {
      const userId = parseInput(idSchema, userIdInput);
      const rows = await read(ctx, (tx) =>
        tx
          .select({ team, isLead: teamMember.isLead })
          .from(teamMember)
          .innerJoin(
            team,
            and(
              eq(team.orgId, teamMember.orgId),
              eq(team.id, teamMember.teamId),
            ),
          )
          .where(
            and(eq(teamMember.orgId, orgId), eq(teamMember.userId, userId)),
          )
          .orderBy(team.nameKey, team.id),
      );
      return rows.map((row) => ({ ...toTeam(row.team), isLead: row.isLead }));
    },
  };
}
