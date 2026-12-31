// Telling people about a running workflow (#173, "Notifications"): whose step
// it is, who has to act, and how it ended. Each is one of core's own
// notification types. They belong to the organization, as the item does; only
// those that managers get are about the item's home workspace. All are written
// through the outbox in the transaction of the move, and go with it when it
// rolls back.
import { type SQL, sql } from "drizzle-orm";
import { WORKSPACE_PERMISSIONS } from "@mediaapp/shared";
import type { Transaction } from "../db/client.ts";
import type { WORKFLOW_PERFORMERS } from "../db/schema.ts";
import {
  type CoreNotification,
  writeCoreNotifications,
} from "../notifications/delivery.ts";
import { usersWhoHold } from "../workspaces/access.ts";
import { asWholeOrganization } from "../workspaces/workspaces.ts";
import { holderActive } from "./holders.ts";

/** The most recipients one notification names; `notifyInput` refuses more. */
const RECIPIENTS = 500;

/**
 * The most bytes a title and a note take in a notification, as JSON. Both
 * fit in its parameters (`NOTIFY_PARAMS_BYTES`) with room for the rest, the
 * longest name of a step included, whatever the script; the whole note is on
 * the item's page.
 */
const TITLE_BYTES = 1600;
const NOTE_BYTES = 2000;

const jsonBytes = (text: string) =>
  Buffer.byteLength(JSON.stringify(text), "utf8");

/** `text`, cut between characters to at most `bytes` bytes as JSON. */
function excerpt(text: string, bytes: number): string {
  if (jsonBytes(text) <= bytes) return text;
  // The ellipsis and the quotation marks.
  let left = bytes - jsonBytes("…");
  let kept = "";
  for (const character of text) {
    left -= jsonBytes(character) - 2;
    if (left < 0) break;
    kept += character;
  }
  return `${kept.trimEnd()}…`;
}

/** The item a notification is about. */
interface Subject {
  item_id: string;
  title: string;
}

const about = (
  { item_id: itemId, title }: Subject,
  params: Record<string, string | number>,
) => ({
  params: { item: excerpt(title, TITLE_BYTES), ...params },
  target: { route: "item", params: { itemId } },
  groupKey: `core.item:${itemId}`,
});

/** Which step it is: its place, and its own name if it has one. */
const placed = ({
  position,
  name,
}: {
  position: number;
  name: string | null;
}) => ({
  step: position,
  ...(name === null ? {} : { stepName: name }),
});

const noted = (note: string) => ({ note: excerpt(note, NOTE_BYTES) });

/** The unfinished step of a run, and who can do it now. */
interface Standing extends Subject, Record<string, unknown> {
  /** The item's home workspace. */
  home_id: string;
  position: number;
  name: string | null;
  performer: (typeof WORKFLOW_PERFORMERS)[number] | null;
  team_id: string | null;
  held: boolean;
  holder_id: string | null;
  holder_active: boolean;
  /** For a step that is always one person's: whose, and if a member still. */
  person_id: string | null;
  person_active: boolean;
  /** Whether its team is active and has a member. */
  team_able: boolean;
}

/**
 * The steps that running workflows are at, among those `which` chooses. In
 * it, `o` is the step as the item is at it, `s` the step of the version and
 * `who.id` the person it always goes to. An item in the trash is left out.
 *
 * `offset 0` keeps each lookup by its key, as in `tellModules`: joined freely,
 * PostgreSQL may read whole tables for each workflow while its statistics lag
 * behind. The run is looked up by its item too, which the index of running
 * workflows is by. `which` names a run by `o.run_id`.
 */
async function standings(
  tx: Transaction,
  orgId: string,
  which: SQL,
): Promise<Standing[]> {
  const { rows } = await tx.execute<Standing>(
    sql`select i.id as item_id, i.title, i.workspace_id as home_id,
               o.position, s.name, s.performer, s.team_id,
               o.state = 'claimed' as held, o.assignee_id as holder_id,
               ${holderActive(orgId)} as holder_active,
               who.id as person_id,
               exists (
                 select 1 from core.membership m
                  where m.org_id = o.org_id and m.user_id = who.id
               ) as person_active,
               exists (
                 select 1 from core.team_member m
                   join core.team t
                     on t.org_id = m.org_id and t.id = m.team_id
                    and t.archived_at is null
                  where m.org_id = s.org_id and m.team_id = s.team_id
               ) as team_able
          from core.workflow_run_steps o
          cross join lateral (
            select r.definition_id, r.version from core.workflow_runs r
             where r.org_id = o.org_id and r.id = o.run_id
               and r.item_id = o.item_id and r.state = 'running' offset 0
          ) r
          cross join lateral (
            select i.id, i.title, i.workspace_id, i.programme_id
              from core.items i
             where i.org_id = o.org_id and i.id = o.item_id
               and i.trashed_at is null offset 0
          ) i
          cross join lateral (
            select s.org_id, s.name, s.performer, s.team_id, s.user_id
              from core.workflow_steps s
             where s.org_id = o.org_id and s.definition_id = r.definition_id
               and s.version = r.version and s.position = o.position offset 0
          ) s
          cross join lateral (
            select coalesce((
              select p.user_id from core.workflow_step_people p
               where p.org_id = o.org_id and p.definition_id = r.definition_id
                 and p.version = r.version and p.position = o.position
                 and p.programme_id = i.programme_id
            ), s.user_id) as id offset 0
          ) who
         where o.org_id = ${orgId} and o.finished_at is null and ${which}
         order by i.id`,
  );
  return rows;
}

/** Who a step waits for. */
type WaitsFor =
  | { kind: "person"; userId: string }
  | { kind: "team"; teamId: string }
  /** A manager has to choose someone. */
  | { kind: "manager" }
  /** Anyone may take it, or the system does it: nobody is told. */
  | { kind: "nobody" };

function waitsFor(step: Standing): WaitsFor {
  if (step.held) {
    return step.holder_active && step.holder_id
      ? { kind: "person", userId: step.holder_id }
      : { kind: "manager" };
  }
  switch (step.performer) {
    case "assigned":
      return { kind: "manager" };
    case "person":
      return step.person_active && step.person_id
        ? { kind: "person", userId: step.person_id }
        : { kind: "manager" };
    case "team":
      return step.team_able && step.team_id
        ? { kind: "team", teamId: step.team_id }
        : { kind: "manager" };
    default:
      return { kind: "nobody" };
  }
}

/**
 * Tells the managers of each item's home workspace of its step: by default,
 * that they have to choose someone for it.
 */
async function managersOf(
  tx: Transaction,
  orgId: string,
  steps: readonly Standing[],
  type = "workflow_needs_manager",
  params: Record<string, string> = {},
): Promise<CoreNotification[]> {
  const managers = new Map<string, string[]>();
  for (const { home_id } of steps) {
    if (managers.has(home_id)) continue;
    managers.set(
      home_id,
      await usersWhoHold(
        tx,
        orgId,
        home_id,
        WORKSPACE_PERMISSIONS.manageMembers,
      ),
    );
  }
  return steps.flatMap((step) => {
    const to = managers.get(step.home_id) ?? [];
    const input = {
      ...about(step, { ...placed(step), ...params }),
      workspace: step.home_id,
    };
    return Array.from(
      { length: Math.ceil(to.length / RECIPIENTS) },
      (_, part) => ({
        type,
        input: {
          ...input,
          to: to.slice(part * RECIPIENTS, (part + 1) * RECIPIENTS),
        },
      }),
    );
  });
}

/**
 * Tells whoever the step waits for, for each of the runs `runIds`: the person
 * it was given to, the team it waits for, or the managers who have to choose
 * someone. `returned` is the note of whoever sent the item back to the step.
 */
export async function tellOfSteps(
  tx: Transaction,
  orgId: string,
  actorId: string | null,
  runIds: readonly string[],
  returned?: string,
): Promise<void> {
  if (runIds.length === 0) return;
  await asWholeOrganization(tx, async () => {
    const steps = await standings(
      tx,
      orgId,
      sql`o.run_id = any(${sql.param(runIds)}::uuid[])`,
    );
    const told: CoreNotification[] = [];
    const unmanaged: Standing[] = [];
    for (const step of steps) {
      const waits = waitsFor(step);
      const params = placed(step);
      if (waits.kind === "person") {
        told.push({
          type:
            returned === undefined
              ? "workflow_step_given"
              : "workflow_item_returned",
          input: {
            ...about(step, {
              ...params,
              ...(returned === undefined ? {} : noted(returned)),
            }),
            to: [waits.userId],
          },
        });
      } else if (waits.kind === "team") {
        told.push({
          type: "workflow_team_waiting",
          input: { ...about(step, params), teams: [waits.teamId] },
        });
      } else if (waits.kind === "manager") {
        unmanaged.push(step);
      }
    }
    told.push(...(await managersOf(tx, orgId, unmanaged)));
    await writeCoreNotifications(tx, orgId, actorId, told);
  });
}

/**
 * Tells the managers of the item's home workspace that the step a run is at
 * has failed, with the reason its module gave. Nobody is left out as the one
 * who caused it: a failure is nobody's move.
 */
export async function tellOfFailure(
  tx: Transaction,
  orgId: string,
  runId: string,
  note?: string,
): Promise<void> {
  await asWholeOrganization(tx, async () => {
    const steps = await standings(tx, orgId, sql`o.run_id = ${runId}`);
    await writeCoreNotifications(
      tx,
      orgId,
      null,
      await managersOf(
        tx,
        orgId,
        steps,
        "workflow_step_failed",
        note === undefined ? {} : noted(note),
      ),
    );
  });
}

/** What made people unable to do steps they could do before. */
export type Departure =
  /** Someone left the organization, and with it these teams. */
  | { kind: "member"; userId: string; teamIds: readonly string[] }
  | { kind: "team_member"; userId: string; teamId: string }
  | { kind: "team_archived"; teamId: string }
  /** An item is back from the trash, where nobody was told of a departure. */
  | { kind: "item_restored"; itemId: string };

/**
 * Asks the managers to choose someone for each step that nobody can do any
 * more because of a departure. A step that failed is left out: they were told
 * of that. Runs in the transaction of the departure, after it.
 */
export async function tellOfDeparture(
  tx: Transaction,
  orgId: string,
  actorId: string,
  departure: Departure,
): Promise<void> {
  const teamWaits = (teamIds: readonly string[]) =>
    sql`(s.performer = 'team' and o.state = 'waiting'
         and s.team_id = any(${sql.param(teamIds)}::uuid[]))`;
  const left = (): SQL => {
    switch (departure.kind) {
      case "member":
        return sql`(o.assignee_id = ${departure.userId}
                    or (o.state = 'waiting' and who.id = ${departure.userId})
                    or ${teamWaits(departure.teamIds)})`;
      case "team_member":
        return sql`((o.assignee_id = ${departure.userId}
                     and s.team_id = ${departure.teamId})
                    or ${teamWaits([departure.teamId])})`;
      case "team_archived":
        // Only what someone could do until now: the rest was told before.
        return sql`(s.team_id = ${departure.teamId}
                    and (o.state = 'claimed' or s.performer = 'team')
                    and exists (
                      select 1 from core.team_member m
                       where m.org_id = s.org_id and m.team_id = s.team_id
                         and (o.state = 'waiting' or m.user_id = o.assignee_id)))`;
      case "item_restored":
        // A step whose person a manager chooses was told when it came.
        return sql`(o.run_id = (
                      select r.id from core.workflow_runs r
                       where r.org_id = ${orgId} and r.state = 'running'
                         and r.item_id = ${departure.itemId})
                    and (o.state = 'claimed' or s.performer <> 'assigned'))`;
    }
  };
  await asWholeOrganization(tx, async () => {
    const steps = (
      await standings(tx, orgId, sql`o.state <> 'failed' and ${left()}`)
    ).filter((step) => waitsFor(step).kind === "manager");
    await writeCoreNotifications(
      tx,
      orgId,
      actorId,
      await managersOf(tx, orgId, steps),
    );
  });
}

/** The item of a run, and who created it. */
async function subjectOf(
  tx: Transaction,
  orgId: string,
  runId: string,
): Promise<(Subject & { created_by: string | null }) | undefined> {
  const { rows } = await tx.execute<
    Subject & { created_by: string | null } & Record<string, unknown>
  >(
    sql`select i.id as item_id, i.title, i.created_by
          from core.workflow_runs r
          join core.items i on i.org_id = r.org_id and i.id = r.item_id
         where r.org_id = ${orgId} and r.id = ${runId}`,
  );
  return rows[0];
}

/** Tells `userId` that an exception took the step `step` from them. */
export async function tellOfTaking(
  tx: Transaction,
  orgId: string,
  actorId: string | null,
  runId: string,
  {
    userId,
    step,
    reason,
  }: {
    userId: string;
    step: { position: number; name: string | null };
    reason: string;
  },
): Promise<void> {
  const item = await subjectOf(tx, orgId, runId);
  if (!item) return;
  await writeCoreNotifications(tx, orgId, actorId, [
    {
      type: "workflow_step_taken",
      input: {
        ...about(item, { ...placed(step), ...noted(reason) }),
        to: [userId],
      },
    },
  ]);
}

/**
 * Tells whoever created the item how its workflow ended, with the note of a
 * rejection or a cancellation.
 */
export async function tellOfEnd(
  tx: Transaction,
  orgId: string,
  actorId: string | null,
  runId: string,
  state: "done" | "rejected" | "cancelled",
  note?: string,
): Promise<void> {
  const item = await subjectOf(tx, orgId, runId);
  if (!item?.created_by) return;
  await writeCoreNotifications(tx, orgId, actorId, [
    {
      type: "workflow_ended",
      input: {
        ...about(item, { state, ...(note === undefined ? {} : noted(note)) }),
        to: [item.created_by],
      },
    },
  ]);
}
