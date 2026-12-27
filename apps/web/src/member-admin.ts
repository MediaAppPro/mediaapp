// An organization's members, for its owners and admins: the list, a
// member's role, removing a member, inviting someone, and the invitations
// still pending with where their emails stand.
import {
  type InvitationDelivery,
  type InvitationRenewal,
  type Role,
  type VisibleWorkspace,
  type WorkspaceRole,
  accountRoutes,
} from "@mediaapp/shared";
import type { Api } from "./api.ts";

export interface Member {
  userId: string;
  name: string;
  email: string;
  role: Role;
  /** True for one member: the organization's primary owner. */
  primaryOwner: boolean;
  /** When they joined, as the server writes a moment. */
  joinedAt: string;
}

/** The roles from the one that may do least to the one that may do most. */
export const ROLES_ASCENDING: readonly Role[] = ["member", "admin", "owner"];

/** The organization's members, by name. */
export async function listMembers(api: Api): Promise<Member[]> {
  const { members } = await api(accountRoutes.listMembers);
  return members;
}

export async function changeMemberRole(
  api: Api,
  userId: string,
  role: Role,
): Promise<void> {
  await api(accountRoutes.changeMemberRole, {
    params: { userId },
    body: { role },
  });
}

/** Makes another owner the primary owner in the signed-in person's place. */
export async function passPrimaryOwner(
  api: Api,
  userId: string,
): Promise<void> {
  await api(accountRoutes.passPrimaryOwner, { body: { userId } });
}

/**
 * The name of the organization's primary owner, for any member to be told.
 * Undefined where there is none to show: a blank name, or a list that could
 * not be read, which must not keep the page that names them from opening.
 */
export async function primaryOwnerName(api: Api): Promise<string | undefined> {
  try {
    const { members } = await api(accountRoutes.listMemberNames);
    return members.find((one) => one.primaryOwner)?.name.trim() || undefined;
  } catch {
    return undefined;
  }
}

/** Removes a member. With one's own id, it is how one leaves. */
export async function removeMember(api: Api, userId: string): Promise<void> {
  await api(accountRoutes.removeMember, { params: { userId } });
}

export interface InvitationInput {
  email: string;
  role: Role;
  /** A workspace to join on acceptance, by id, with a role there. */
  workspaceId?: string;
  workspaceRoleId?: string;
}

/**
 * The request an invitation form becomes. A workspace goes with a role,
 * and a form value left empty is none.
 */
export function invitationRequest(input: InvitationInput): InvitationInput {
  const { workspaceId, workspaceRoleId } = input;
  return {
    email: input.email.trim(),
    role: input.role,
    ...(workspaceId && workspaceRoleId ? { workspaceId, workspaceRoleId } : {}),
  };
}

/**
 * Where an invitation may place someone, offered while the organization
 * has several open workspaces (#105, decision 9): the open workspaces and
 * the open workspace roles. Inviting is for owners and admins, who may
 * give every role.
 */
export interface InvitationPlaces {
  workspaces: readonly VisibleWorkspace[];
  roles: readonly WorkspaceRole[];
}

/**
 * The role offered first once a workspace is chosen: Contributor, as when
 * a member is added to a workspace, otherwise the first open role.
 */
export function firstInvitedRole(
  roles: readonly Pick<WorkspaceRole, "id" | "key">[],
): string {
  return (
    (roles.find((role) => role.key === "contributor") ?? roles[0])?.id ?? ""
  );
}

/**
 * A new invitation, as the server answers: with its link, the one time the
 * app can read it, and whether it was also emailed.
 */
export interface NewInvitation {
  id: string;
  link?: string;
  emailed?: true;
}

const newInvitation = (answer: {
  id: string;
  link?: string | undefined;
  emailed?: boolean | undefined;
}): NewInvitation => ({
  id: answer.id,
  ...(answer.link === undefined ? {} : { link: answer.link }),
  ...(answer.emailed === true ? { emailed: true } : {}),
});

/**
 * Invites someone. The answer carries the link to copy; while the
 * installation sends email, the invitation is emailed too.
 */
export async function inviteMember(
  api: Api,
  input: InvitationInput,
): Promise<NewInvitation> {
  return newInvitation(
    await api(accountRoutes.createInvitation, {
      body: invitationRequest(input),
    }),
  );
}

/** An invitation that can still be accepted. */
export interface PendingInvitation {
  id: string;
  email: string;
  role: Role;
  createdAt: string;
  expiresAt: string;
  delivery: InvitationDelivery;
}

/** The pending invitations, and whether the installation sends email. */
export interface Invitations {
  emailing: boolean;
  invitations: PendingInvitation[];
}

/** The pending invitations, newest first. */
export async function listInvitations(api: Api): Promise<Invitations> {
  return api(accountRoutes.listInvitations);
}

/**
 * Resend (`email`) or Copy link (`link`): a new invitation replaces the one
 * given, whose link stops working.
 */
export async function renewInvitation(
  api: Api,
  invitationId: string,
  by: InvitationRenewal,
): Promise<NewInvitation> {
  return newInvitation(
    await api(accountRoutes.renewInvitation, {
      params: { invitationId },
      body: { by },
    }),
  );
}

/** Withdraws a pending invitation: its link stops working. */
export async function revokeInvitation(
  api: Api,
  invitationId: string,
): Promise<void> {
  await api(accountRoutes.revokeInvitation, { params: { invitationId } });
}

/**
 * Where the email of an invitation just made stands. Until the list shows
 * it, it is queued.
 */
export function deliveryOf(
  invitations: readonly PendingInvitation[],
  id: string,
): InvitationDelivery {
  return invitations.find((one) => one.id === id)?.delivery ?? "queued";
}

/** Whether an email is still on its way, so the list is worth reading again. */
export function emailsUnderWay(invitations: readonly PendingInvitation[]) {
  return invitations.some((one) => one.delivery === "queued");
}

/**
 * How long to wait before reading the list again, after `reads` reads while
 * an email was on its way: soon at first, then less and less often.
 */
export function nextRead(reads: number): number {
  return Math.min(5_000 * 1.5 ** reads, 60_000);
}

/** An invitation link as it is sent to someone: with the app's address. */
export function fullLink(link: string, origin: string): string {
  return origin ? new URL(link, origin).href : link;
}

/** Who is looking at the list, and how many owners the organization has. */
export interface Viewer {
  userId: string;
  role: Role;
}

/**
 * The only owner and the primary owner keep the role and the membership,
 * whoever asks.
 */
function kept(member: Member, members: readonly Member[]): boolean {
  return (
    member.primaryOwner ||
    (member.role === "owner" &&
      members.filter((other) => other.role === "owner").length < 2)
  );
}

/*
 * What the page offers. These follow the server's rules so that nothing is
 * offered that would be refused; the server decides either way, and what it
 * refuses is shown in words.
 */

/** The roles `viewer` may give `member`, other than the one they have. */
export function rolesToGive(
  viewer: Viewer,
  member: Member,
  members: readonly Member[],
): Role[] {
  if (kept(member, members)) return [];
  const self = viewer.userId === member.userId;
  return ROLES_ASCENDING.filter((next) => {
    if (next === member.role) return false;
    if (viewer.role === "owner") return true;
    if (viewer.role !== "admin" || next === "owner") return false;
    return self || member.role === "member";
  });
}

/**
 * Whether the viewer could give `member` their role back after changing it
 * to `role`. An admin cannot take back the admin role they gave.
 */
export function reversible(
  viewer: Viewer,
  member: Member,
  role: Role,
  members: readonly Member[],
): boolean {
  const changed = { ...member, role };
  const after = members.map((other) =>
    other.userId === member.userId ? changed : other,
  );
  return rolesToGive(viewer, changed, after).includes(member.role);
}

/** Whether `viewer` may remove `member`; anyone may leave. */
export function mayRemove(
  viewer: Viewer,
  member: Member,
  members: readonly Member[],
): boolean {
  if (kept(member, members)) return false;
  if (viewer.userId === member.userId || viewer.role === "owner") return true;
  return viewer.role === "admin" && member.role === "member";
}

/** Whether `viewer`, if they are the primary owner, may pass that to `member`. */
export function mayPassPrimaryOwner(
  viewer: Viewer,
  member: Member,
  members: readonly Member[],
): boolean {
  return (
    member.role === "owner" &&
    member.userId !== viewer.userId &&
    members.some((one) => one.userId === viewer.userId && one.primaryOwner)
  );
}

/** The roles `role` may invite someone with: none above its own. */
export function rolesToInvite(role: Role): Role[] {
  if (role === "owner") return [...ROLES_ASCENDING];
  return role === "admin" ? ["member", "admin"] : [];
}
