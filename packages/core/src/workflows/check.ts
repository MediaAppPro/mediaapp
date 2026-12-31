// The check of a workflow definition (module contract, section 14; #173).
// A definition is checked as a whole, so the answer names everything that is
// missing and the step it is missing from.
import {
  type WorkflowPerformerInput,
  type WorkflowProblem,
  type WorkflowProblemCode,
  type WorkflowStep,
  type WorkflowStepInput,
  readStepSettings,
} from "@mediaapp/shared";
import { and, eq, inArray } from "drizzle-orm";
import type { Transaction } from "../db/client.ts";
import { itemProgrammes, membership, team } from "../db/schema.ts";
import type { AvailableWorkflowStep } from "./catalog.ts";

const CREATE = "core/create";
const APPROVE = "core/approve";

type Performer = NonNullable<WorkflowStep["performer"]>;

/** What the steps name, as it is in the organization now. */
interface References {
  /** Each team found, and whether it is archived. */
  teams: ReadonlyMap<string, { archived: boolean }>;
  members: ReadonlySet<string>;
  programmes: ReadonlySet<string>;
}

const present = (ids: (string | null | undefined)[]) => [
  ...new Set(ids.filter((id) => id !== null && id !== undefined)),
];

async function referencesOf(
  tx: Transaction,
  orgId: string,
  steps: readonly WorkflowStepInput[],
): Promise<References> {
  const performers = steps.flatMap(({ performer }) => performer ?? []);
  const people = performers.filter(({ kind }) => kind === "person") as Extract<
    WorkflowPerformerInput,
    { kind: "person" }
  >[];
  const teamIds = present(
    performers.map((performer) =>
      "teamId" in performer ? performer.teamId : null,
    ),
  );
  const exceptions = people.flatMap((performer) => performer.exceptions);
  const userIds = present([
    ...people.map(({ userId }) => userId),
    ...exceptions.map(({ userId }) => userId),
  ]);
  const programmeIds = present(
    exceptions.map(({ programmeId }) => programmeId),
  );

  const teams =
    teamIds.length === 0
      ? []
      : await tx
          .select({ id: team.id, archivedAt: team.archivedAt })
          .from(team)
          .where(and(eq(team.orgId, orgId), inArray(team.id, teamIds)));
  const members =
    userIds.length === 0
      ? []
      : await tx
          .select({ id: membership.userId })
          .from(membership)
          .where(
            and(
              eq(membership.orgId, orgId),
              inArray(membership.userId, userIds),
            ),
          );
  const programmes =
    programmeIds.length === 0
      ? []
      : await tx
          .select({ id: itemProgrammes.id })
          .from(itemProgrammes)
          .where(
            and(
              eq(itemProgrammes.orgId, orgId),
              inArray(itemProgrammes.id, programmeIds),
            ),
          );
  return {
    teams: new Map(
      teams.map(({ id, archivedAt }) => [
        id,
        { archived: archivedAt !== null },
      ]),
    ),
    members: new Set(members.map(({ id }) => id)),
    programmes: new Set(programmes.map(({ id }) => id)),
  };
}

type Report = (
  code: WorkflowProblemCode,
  details?: Omit<WorkflowProblem, "step" | "code">,
) => void;

/** The performer with every part filled in, or undefined with a report. */
function checkPerformer(
  performer: WorkflowPerformerInput,
  { teams, members, programmes }: References,
  report: Report,
): Performer | undefined {
  const person = (
    userId: string | null | undefined,
    details?: { programmeId: string },
  ) => {
    if (!userId) report("person_missing", details);
    else if (!members.has(userId)) report("person_not_member", details);
    else return userId;
    return undefined;
  };

  switch (performer.kind) {
    case "anyone":
      return { kind: "anyone" };
    case "team":
    case "assigned": {
      const { kind, teamId } = performer;
      const found = teamId ? teams.get(teamId) : undefined;
      if (!teamId) report("team_missing");
      else if (!found) report("team_not_found");
      else if (found.archived) report("team_archived");
      else return { kind, teamId };
      return undefined;
    }
    case "person": {
      const userId = person(performer.userId);
      const exceptions = new Map<string, string>();
      const seen = new Set<string>();
      for (const { programmeId, userId } of performer.exceptions) {
        if (seen.has(programmeId))
          report("programme_repeated", { programmeId });
        else if (!programmes.has(programmeId)) {
          report("programme_not_found", { programmeId });
        }
        seen.add(programmeId);
        const other = person(userId, { programmeId });
        if (other) exceptions.set(programmeId, other);
      }
      return userId === undefined
        ? undefined
        : {
            kind: "person",
            userId,
            exceptions: [...exceptions].map(([programmeId, userId]) => ({
              programmeId,
              userId,
            })),
          };
    }
  }
}

/**
 * Checks a definition: the steps to save, or everything that is missing or
 * wrong, in the order of the steps. `available` are the step types the
 * organization can use. It reads the teams, people and programmes the steps
 * name in `tx`, so the answer holds for the transaction that saves them or
 * turns the definition on.
 */
export async function checkWorkflow(
  tx: Transaction,
  orgId: string,
  available: readonly AvailableWorkflowStep[],
  input: readonly WorkflowStepInput[],
): Promise<{ steps: WorkflowStep[] } | { problems: WorkflowProblem[] }> {
  const types = new Map(available.map(({ type, step }) => [type, step]));
  const references = await referencesOf(tx, orgId, input);
  const problems: WorkflowProblem[] = [];
  const steps: WorkflowStep[] = [];

  if (input[0]?.type !== CREATE) {
    problems.push({ step: 1, code: "create_missing" });
  }
  for (const [index, { name, type, settings, performer, returnTo }] of [
    ...input.entries(),
  ]) {
    const position = index + 1;
    const report: Report = (code, details) =>
      problems.push({ step: position, code, ...details });

    if (index > 0 && type === CREATE) report("create_not_first");

    // Approvals are core's, so what follows holds without the declaration.
    if (type !== APPROVE) {
      if (returnTo) report("return_not_allowed");
    } else if (!returnTo) report("return_missing");
    else if (returnTo >= position) report("return_not_earlier");

    const declared = types.get(type);
    if (!declared) {
      // Without its declaration, nothing more can be said about the step.
      report("type_unavailable");
      continue;
    }

    const read = readStepSettings(declared.settings, settings);
    if ("issues" in read) report("settings_invalid", { issues: read.issues });

    let chosen: Performer | undefined;
    if (declared.performedBy === "system") {
      if (performer) report("performer_not_allowed");
    } else if (!performer) {
      report("performer_missing");
    } else if (type === CREATE && performer.kind === "assigned") {
      // There is no item yet for a manager to choose someone for.
      report("performer_not_allowed");
    } else {
      chosen = checkPerformer(performer, references, report);
    }

    steps.push({
      name: name || null,
      type,
      settings: "values" in read ? read.values : {},
      performer: chosen ?? null,
      returnTo: returnTo ?? null,
    });
  }
  return problems.length > 0 ? { problems } : { steps };
}
