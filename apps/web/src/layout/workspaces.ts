// Made-up workspaces, members and access history for layout.html, with
// long names in both scripts so that the narrowest screens are tried. The
// people are those of the members page (main.tsx), by the same ids.
import type {
  AccessHistoryEntry,
  VisibleWorkspace,
  WorkspaceMember,
  WorkspaceRole,
} from "@mediaapp/shared";
import { types } from "./items.ts";

const id = (suffix: string) => `0198f2c4-7b8e-7a51-9b3c-2f4d6e8a${suffix}`;

const HASSAN = id("0c20");
const ZAINAB = id("0c21");
const OMAR = id("0c22");
const NOOR = id("0c23");

/** The teams of `teams.ts`, by the same ids. */
const NIGHT_DESK = id("0d01");
const GRAPHICS = id("0d02");

const MANAGER = id("0e01");
const CONTRIBUTOR = id("0e02");
const REVIEWER = id("0e03");
const LEGAL = id("0e04");

export const workspaceRoles: WorkspaceRole[] = [
  {
    id: MANAGER,
    key: "manager",
    name: null,
    permissions: [
      "studio.review.approve",
      "studio.task.assign",
      "studio.task.read",
      "workspace.members.manage",
    ],
    holders: 2,
    teamHolders: [],
  },
  {
    id: CONTRIBUTOR,
    key: "contributor",
    name: null,
    permissions: ["studio.task.read"],
    holders: 4,
    teamHolders: [
      {
        teamId: NIGHT_DESK,
        team: "Night desk — Arabic and English bulletins",
        teamArchived: false,
        workspaceId: id("0f02"),
        workspaceNumber: 2,
        workspaceArchived: false,
      },
    ],
  },
  {
    id: REVIEWER,
    key: "reviewer",
    name: null,
    permissions: ["studio.review.approve", "studio.task.read"],
    holders: 1,
    teamHolders: [],
  },
  {
    id: LEGAL,
    key: null,
    name: "Legal and compliance reviewers for partner channels",
    permissions: ["studio.review.approve"],
    holders: 0,
    teamHolders: [
      {
        teamId: GRAPHICS,
        team: "فريق الرسوم المتحركة",
        teamArchived: true,
        workspaceId: id("0f03"),
        workspaceNumber: 3,
        workspaceArchived: true,
      },
    ],
  },
].map((role, position) => ({ ...role, position, archived: false }));

/** The workspace-scoped permissions, by module, core's first. */
export const rolePermissions = [
  { key: "workspace.members.manage", moduleId: "core" },
  { key: "studio.task.read", moduleId: "studio" },
  { key: "studio.task.assign", moduleId: "studio" },
  { key: "studio.review.approve", moduleId: "studio" },
  // Billing is turned off on the layout page: its row is not shown.
  { key: "billing.invoice.approve", moduleId: "billing" },
];

/** The workspaces; with `one`, only workspace 0. */
export function layoutWorkspaces(one: boolean): VisibleWorkspace[] {
  const all: VisibleWorkspace[] = [
    { id: id("0f00"), number: 0, key: "default", name: null, archived: false },
    {
      id: id("0f01"),
      number: 1,
      key: null,
      name: "Al-Rafidain Satellite Channel — Evening News Desk",
      archived: false,
    },
    {
      id: id("0f02"),
      number: 2,
      key: null,
      name: "قسم البرامج الوثائقية والإنتاج المشترك",
      archived: false,
    },
    {
      id: id("0f03"),
      number: 3,
      key: null,
      name: "Summer campaign 2025",
      archived: true,
    },
  ];
  return one ? all.slice(0, 1) : all;
}

/**
 * Workspace 2's members and teams. As an owner every action is on; as a
 * member who manages it (`asManager`), their own role and a stronger one
 * are off, and so is changing the role of the team they are in. Omar is
 * there only through a team; Noor directly and through it.
 */
export function workspaceMembers(asManager: boolean, self: string) {
  const members: WorkspaceMember[] = [
    {
      userId: HASSAN,
      name: "Hassan Abdelrahman Al-Mansouri",
      roleId: CONTRIBUTOR,
      throughTeams: [],
      organizationRole: "admin",
      canChange: !asManager,
      canRemove: !asManager,
    },
    {
      userId: OMAR,
      name: "Omar Saleh",
      roleId: null,
      throughTeams: [
        {
          teamId: NIGHT_DESK,
          name: "Night desk — Arabic and English bulletins",
        },
      ],
      organizationRole: "member",
      canChange: false,
      canRemove: false,
    },
    {
      userId: ZAINAB,
      name: "Zainab Mostafavi",
      roleId: MANAGER,
      throughTeams: [],
      organizationRole: "member",
      canChange: !asManager,
      canRemove: !asManager,
    },
    {
      userId: NOOR,
      name: "نور الهدى حسيني",
      roleId: LEGAL,
      throughTeams: [
        {
          teamId: NIGHT_DESK,
          name: "Night desk — Arabic and English bulletins",
        },
      ],
      organizationRole: "member",
      canChange: true,
      canRemove: true,
    },
    {
      userId: self,
      name: "Sara Karimzadeh-Haddad",
      roleId: asManager ? REVIEWER : CONTRIBUTOR,
      throughTeams: [],
      organizationRole: asManager ? "member" : "owner",
      canChange: !asManager,
      canRemove: true,
    },
  ];
  return {
    members,
    teams: [
      {
        teamId: NIGHT_DESK,
        name: "Night desk — Arabic and English bulletins",
        archived: false,
        roleId: CONTRIBUTOR,
        memberCount: 2,
        canChange: !asManager,
        canRemove: true,
      },
      {
        teamId: GRAPHICS,
        name: "فريق الرسوم المتحركة",
        archived: true,
        roleId: MANAGER,
        memberCount: 0,
        canChange: false,
        canRemove: !asManager,
      },
    ],
    roles: workspaceRoles.map(({ id: roleId, key, name }) => ({
      id: roleId,
      key,
      name,
    })),
    assignableRoleIds: asManager
      ? [REVIEWER, LEGAL]
      : workspaceRoles.map((role) => role.id),
  };
}

/** A few access changes of every kind the history names. */
export function accessEntries(self: string): AccessHistoryEntry[] {
  const at = (day: number) => `2026-12-${day}T09:30:00.000Z`;
  const inWorkspace = {
    subjectType: "workspace" as const,
    subjectId: id("0f02"),
    workspaceNumber: 2,
  };
  return [
    {
      id: id("0a01"),
      at: at(16),
      actorId: self,
      ...inWorkspace,
      change: {
        action: "member.role_changed",
        userId: NOOR,
        from: REVIEWER,
        to: LEGAL,
      },
    },
    {
      id: id("0a02"),
      at: at(15),
      actorId: ZAINAB,
      ...inWorkspace,
      change: { action: "member.added", userId: NOOR, roleId: REVIEWER },
    },
    {
      id: id("0a03"),
      at: at(14),
      actorId: HASSAN,
      ...inWorkspace,
      change: {
        action: "workspace.renamed",
        from: "Documentaries",
        to: "قسم البرامج الوثائقية والإنتاج المشترك",
      },
    },
    {
      id: id("0a07"),
      at: at(14),
      actorId: ZAINAB,
      ...inWorkspace,
      change: {
        action: "workflow.mode_changed",
        typeId: types[0]?.id ?? "",
        from: "optional",
        to: "required",
      },
    },
    {
      id: id("0a05"),
      at: at(13),
      actorId: HASSAN,
      ...inWorkspace,
      change: { action: "team.added", teamId: NIGHT_DESK, roleId: CONTRIBUTOR },
    },
    {
      id: id("0a04"),
      at: at(13),
      actorId: null,
      subjectType: "workspace_role",
      subjectId: LEGAL,
      workspaceNumber: null,
      change: { action: "permissions.changed", granted: [], revoked: [] },
    },
    {
      id: id("0a06"),
      at: at(12),
      actorId: HASSAN,
      subjectType: "organization",
      subjectId: id("0c12"),
      workspaceNumber: null,
      change: { action: "primary_owner.changed", from: HASSAN, to: self },
    },
  ];
}
