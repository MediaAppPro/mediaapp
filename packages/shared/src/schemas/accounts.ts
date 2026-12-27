// Request and response schemas for setup, organizations, the session's
// organization, members and invitations.
import * as z from "zod";
import {
  displayName,
  email,
  id,
  password,
  personName,
  role,
  secret,
  slug,
  timestamp,
} from "./common.ts";
import { timeZone } from "./organization.ts";
import { locale } from "./profile.ts";
import { defineRoutes } from "./routes.ts";

const organizationInput = z.strictObject({ name: displayName, slug });

/** How long an invitation can be accepted, in days. */
export const INVITATION_DAYS = 7;

const invitationLink = z.strictObject({ org: id, token: secret });

/**
 * Where a pending invitation's email stands (#104), from its delivery
 * record: `none` when it was not emailed and its link is passed on by hand.
 */
export const INVITATION_DELIVERIES = [
  "none",
  "queued",
  "sent",
  "failed",
] as const;
export type InvitationDelivery = (typeof INVITATION_DELIVERIES)[number];

/**
 * How long after an invitation email no second one goes to the same address
 * in the organization, in seconds.
 */
export const INVITATION_EMAIL_INTERVAL = 60;

/** How a renewed invitation reaches the person: emailed, or a link to copy. */
export const INVITATION_RENEWALS = ["email", "link"] as const;
export type InvitationRenewal = (typeof INVITATION_RENEWALS)[number];

/**
 * A new invitation. `link`, which core always returns, is the one time the
 * server gives it. `emailed` says whether it was also emailed.
 */
const madeInvitation = z.object({
  id,
  link: z.string().optional(),
  emailed: z.boolean().optional(),
});

export const accountRoutes = defineRoutes({
  setupStatus: {
    method: "GET",
    url: "/api/setup",
    schema: {
      response: { 200: z.object({ open: z.boolean() }) },
    },
  },

  setup: {
    method: "POST",
    url: "/api/setup",
    schema: {
      body: z.strictObject({
        token: secret,
        email,
        name: personName,
        password,
        organization: organizationInput,
        /**
         * The time zone and language the owner's browser offers for the
         * organization. One the server does not know gives `UTC` or `en`;
         * setup goes on.
         */
        timeZone: timeZone.optional(),
        defaultLanguage: locale.optional(),
      }),
      response: { 201: z.object({ orgId: id, userId: id }) },
    },
  },

  listOrganizations: {
    method: "GET",
    url: "/api/organizations",
    schema: {
      response: {
        200: z.array(
          z.object({ orgId: id, slug: z.string(), name: z.string(), role }),
        ),
      },
    },
  },

  createOrganization: {
    method: "POST",
    url: "/api/organizations",
    schema: {
      body: organizationInput,
      response: { 201: z.object({ orgId: id }) },
    },
  },

  selectOrganization: {
    method: "POST",
    url: "/api/session/organization",
    schema: {
      body: z.strictObject({ orgId: id }),
      response: { 204: z.undefined() },
    },
  },

  currentOrganization: {
    method: "GET",
    url: "/api/organizations/current",
    schema: {
      response: { 200: z.object({ orgId: id, role }) },
    },
  },

  createInvitation: {
    method: "POST",
    url: "/api/organizations/current/invitations",
    schema: {
      // Optionally a workspace and a role there, both or neither (#105):
      // the person joins it with that role on acceptance.
      body: z
        .strictObject({
          email,
          role,
          workspaceId: id.optional(),
          workspaceRoleId: id.optional(),
        })
        .refine(
          (body) =>
            (body.workspaceId === undefined) ===
            (body.workspaceRoleId === undefined),
          {
            message: "give workspaceId and workspaceRoleId together",
            path: ["workspaceRoleId"],
          },
        ),
      response: { 201: madeInvitation },
    },
  },

  // For owners and admins: the invitations that can still be accepted, and
  // whether the install sends email. Never a token or a link, and nothing
  // from a delivery record but where it stands.
  listInvitations: {
    method: "GET",
    url: "/api/organizations/current/invitations",
    schema: {
      response: {
        200: z.object({
          emailing: z.boolean(),
          invitations: z.array(
            z.object({
              id,
              email: z.string(),
              role,
              createdAt: timestamp,
              expiresAt: timestamp,
              delivery: z.enum(INVITATION_DELIVERIES),
            }),
          ),
        }),
      },
    },
  },

  // Resend (`email`) and Copy link (`link`): a new invitation for the same
  // address and role replaces the old one, whose link stops working.
  renewInvitation: {
    method: "POST",
    url: "/api/organizations/current/invitations/:invitationId/renew",
    schema: {
      params: z.strictObject({ invitationId: id }),
      body: z.strictObject({ by: z.enum(INVITATION_RENEWALS) }),
      response: { 201: madeInvitation },
    },
  },

  // Withdraws a pending invitation: its link stops working.
  revokeInvitation: {
    method: "DELETE",
    url: "/api/organizations/current/invitations/:invitationId",
    schema: {
      params: z.strictObject({ invitationId: id }),
      response: { 204: z.undefined() },
    },
  },

  listMembers: {
    method: "GET",
    url: "/api/organizations/current/members",
    schema: {
      response: {
        // Inside an object, so that paging can be added without breaking.
        200: z.object({
          members: z.array(
            z.object({
              userId: id,
              name: z.string(),
              email: z.string(),
              role,
              /** True for one member: the organization's primary owner. */
              primaryOwner: z.boolean(),
              joinedAt: timestamp,
            }),
          ),
        }),
      },
    },
  },

  // Who did what, for every member: only names, never email addresses or
  // roles, so that any member may read it. The primary owner is marked, so
  // that the app can say who turns modules on and off.
  listMemberNames: {
    method: "GET",
    url: "/api/organizations/current/member-names",
    schema: {
      response: {
        200: z.object({
          members: z.array(
            z.object({
              userId: id,
              name: z.string(),
              primaryOwner: z.boolean(),
            }),
          ),
        }),
      },
    },
  },

  changeMemberRole: {
    method: "PATCH",
    url: "/api/organizations/current/members/:userId",
    schema: {
      params: z.strictObject({ userId: id }),
      body: z.strictObject({ role }),
      response: { 200: z.object({ userId: id, role }) },
    },
  },

  // For the primary owner: another owner takes the title in their place.
  passPrimaryOwner: {
    method: "PUT",
    url: "/api/organizations/current/primary-owner",
    schema: {
      body: z.strictObject({ userId: id }),
      response: { 200: z.object({ userId: id }) },
    },
  },

  removeMember: {
    method: "DELETE",
    url: "/api/organizations/current/members/:userId",
    schema: {
      params: z.strictObject({ userId: id }),
      response: { 204: z.undefined() },
    },
  },

  // A POST, so that the token travels in the body and never in an address,
  // which servers and proxies write to their logs.
  previewInvitation: {
    method: "POST",
    url: "/api/invitations/preview",
    schema: {
      body: invitationLink,
      response: {
        200: z.object({
          email: z.string(),
          role,
          organizationName: z.string(),
        }),
      },
    },
  },

  acceptInvitation: {
    method: "POST",
    url: "/api/invitations/accept",
    schema: {
      // Name and password are needed only to create an account, when the
      // request has no session; the route checks that.
      body: invitationLink.extend({
        name: personName.optional(),
        password: password.optional(),
      }),
      response: {
        200: z.object({ orgId: id, role }),
        201: z.object({ orgId: id, role }),
      },
    },
  },
});
