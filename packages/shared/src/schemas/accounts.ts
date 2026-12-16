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
import { defineRoutes } from "./routes.ts";

const organizationInput = z.strictObject({ name: displayName, slug });

/** How long an invitation can be accepted, in days. */
export const INVITATION_DAYS = 7;

const invitationLink = z.strictObject({ org: id, token: secret });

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
      body: z.strictObject({ email, role }),
      response: {
        // The link to copy; core always returns it. `emailed` says whether
        // the invitation was also emailed.
        201: z.object({
          id,
          link: z.string().optional(),
          emailed: z.boolean().optional(),
        }),
      },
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
              joinedAt: timestamp,
            }),
          ),
        }),
      },
    },
  },

  // Who did what, for every member: only names, never email addresses or
  // roles, so that any member may read it.
  listMemberNames: {
    method: "GET",
    url: "/api/organizations/current/member-names",
    schema: {
      response: {
        200: z.object({
          members: z.array(z.object({ userId: id, name: z.string() })),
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
