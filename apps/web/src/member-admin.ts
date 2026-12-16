// An organization's members, for its owners and admins: the list, a
// member's role, removing a member, inviting someone, and the invitations
// still pending with where their emails stand.
import {
  type InvitationDelivery,
  type InvitationRenewal,
  type Role,
  accountRoutes,
} from "@mediaapp/shared";
import type { Api } from "./api.ts";

export interface Member {
  userId: string;
  name: string;
  email: string;
  role: Role;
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

/** Removes a member. With one's own id, it is how one leaves. */
export async function removeMember(api: Api, userId: string): Promise<void> {
  await api(accountRoutes.removeMember, { params: { userId } });
}

export interface InvitationInput {
  email: string;
  role: Role;
}

/** The request an invitation form becomes. */
export function invitationRequest(input: InvitationInput): InvitationInput {
  return { email: input.email.trim(), role: input.role };
}

/**
 * A new invitation, as the server answers: the link only when it was not
 * emailed, the one time the app can read it.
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
 * Invites someone. While the installation sends email, the invitation is
 * emailed and the answer has no link; otherwise it carries the link to copy.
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

/** The only owner keeps the role and the membership, whoever asks. */
function onlyOwner(member: Member, members: readonly Member[]): boolean {
  return (
    member.role === "owner" &&
    members.filter((other) => other.role === "owner").length < 2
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
  if (onlyOwner(member, members)) return [];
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
  if (onlyOwner(member, members)) return false;
  if (viewer.userId === member.userId || viewer.role === "owner") return true;
  return viewer.role === "admin" && member.role === "member";
}

/** The roles `role` may invite someone with: none above its own. */
export function rolesToInvite(role: Role): Role[] {
  if (role === "owner") return [...ROLES_ASCENDING];
  return role === "admin" ? ["member", "admin"] : [];
}
