// Made-up teams for layout.html (#103), with long names in both scripts so
// that the narrowest screens are tried. The people are those of the members
// page (main.tsx) and the workspaces and roles those of workspaces.ts, by
// the same ids.
import type {
  TeamDetail,
  TeamHistoryPage,
  TeamSummary,
} from "@mediaapp/shared";
import { layoutWorkspaces, workspaceRoles } from "./workspaces.ts";

const id = (suffix: string) => `0198f2c4-7b8e-7a51-9b3c-2f4d6e8a${suffix}`;

const HASSAN = id("0c20");
const ZAINAB = id("0c21");
const OMAR = id("0c22");
const NOOR = id("0c23");

const NIGHT_DESK = id("0d01");
const GRAPHICS = id("0d02");
const SPORTS = id("0d03");

const at = (day: number) => `2026-12-${day}T09:30:00.000Z`;

const team = (
  teamId: string,
  name: string,
  fields: Partial<TeamSummary> = {},
): TeamSummary => ({
  id: teamId,
  name,
  description: null,
  archivedAt: null,
  createdBy: HASSAN,
  createdAt: at(1),
  updatedAt: at(2),
  leadIds: [],
  memberCount: 0,
  isMember: false,
  ...fields,
});

/** The active teams, or the archived ones. */
export function layoutTeams(archived: boolean): TeamSummary[] {
  if (archived) {
    return [
      team(GRAPHICS, "فريق الرسوم المتحركة", {
        archivedAt: at(10),
        memberCount: 0,
      }),
    ];
  }
  return [
    team(NIGHT_DESK, "Night desk — Arabic and English bulletins", {
      leadIds: [ZAINAB, HASSAN],
      memberCount: 4,
      isMember: true,
    }),
    // No lead: the list says so.
    team(SPORTS, "Sports", { memberCount: 1 }),
  ];
}

const role = (key: string) => {
  const found = workspaceRoles.find((one) => one.key === key);
  return { id: found?.id ?? "", key, name: null };
};

/**
 * The night desk as `viewer` sees it: an owner manages it; a lead changes
 * its ordinary members; anyone else only reads it. Workspace 3 is one the
 * viewer cannot open unless they are an owner or admin.
 */
export function layoutTeam(
  viewer: "owner" | "lead" | "member",
  viewerId: string,
): TeamDetail {
  const workspaces = layoutWorkspaces(false);
  const manages = viewer === "owner";
  return {
    team: {
      ...team(NIGHT_DESK, "Night desk — Arabic and English bulletins"),
      description:
        "Evening and overnight bulletins in Arabic and English, from the planning meeting to the last headline.",
    },
    members: [
      {
        userId: viewer === "lead" ? viewerId : ZAINAB,
        isLead: true,
        addedAt: at(3),
      },
      { userId: HASSAN, isLead: true, addedAt: at(3) },
      { userId: OMAR, isLead: false, addedAt: at(4) },
      { userId: NOOR, isLead: false, addedAt: at(5) },
    ],
    workspaces: [
      { workspace: workspaces[1] ?? null, role: role("reviewer") },
      { workspace: workspaces[2] ?? null, role: role("contributor") },
      manages
        ? { workspace: workspaces[3] ?? null, role: role("manager") }
        : { workspace: null, role: role("manager") },
    ],
    canManage: manages,
    canChangeMembers: viewer !== "member",
    canReadHistory: viewer !== "member",
  };
}

/** The night desk's history, with a workspace hidden for a lead. */
export function layoutTeamHistory(hidden: boolean): TeamHistoryPage {
  const workspaces = layoutWorkspaces(false);
  return {
    entries: [
      {
        id: id("0b01"),
        at: at(16),
        actorId: HASSAN,
        change: { action: "member.lead_set", userId: ZAINAB },
      },
      {
        id: id("0b02"),
        at: at(15),
        actorId: ZAINAB,
        change: { action: "member.added", userId: NOOR },
      },
      {
        id: id("0b03"),
        at: at(14),
        actorId: HASSAN,
        change: {
          action: "workspace.added",
          workspaceId: hidden ? null : (workspaces[3]?.id ?? null),
          roleId: role("manager").id,
        },
      },
      {
        id: id("0b04"),
        at: at(13),
        actorId: HASSAN,
        change: {
          action: "team.renamed",
          from: "Night desk",
          to: "Night desk — Arabic and English bulletins",
        },
      },
    ],
    nextCursor: "more",
  };
}
