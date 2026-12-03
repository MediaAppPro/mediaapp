import {
  type Auth,
  CLIENT_IP_HEADER,
  type Cache,
  CoreError,
  type Database,
  type InvitationSender,
  ROLES,
  type Role,
  acceptInvitation,
  createFirstOrganization,
  createInvitation,
  createOrganization,
  createVerifiedAccount,
  deleteAccount,
  findRole,
  isSetupOpen,
  isSetupToken,
  listOrganizations,
  previewInvitation,
  removeMember,
  setActiveOrganization,
} from "@mediaapp/core";
import { fromNodeHeaders } from "better-auth/node";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

export interface AuthServices {
  db: Database;
  cache: Cache;
  auth: Auth;
  multiTenant: boolean;
  /** Absent while no email sender is configured: links are copied instead. */
  sendInvitation?: InvitationSender;
  onCacheError?: (operation: string, error: unknown) => void;
}

type Session = NonNullable<Awaited<ReturnType<Auth["api"]["getSession"]>>>;

export interface OrganizationContext {
  session: Session;
  orgId: string;
  role: Role;
}

/**
 * Better Auth routes that delete sessions. Better Auth deletes from Valkey
 * first and its sign-out ignores a failure there, which would leave the
 * session valid in PostgreSQL while the browser loses its cookie. So these
 * wait until Valkey is reachable.
 */
const REVOKING_ROUTES = new Set([
  "/api/auth/sign-out",
  "/api/auth/revoke-session",
  "/api/auth/revoke-sessions",
  "/api/auth/revoke-other-sessions",
  "/api/auth/change-password",
  "/api/auth/reset-password",
  "/api/auth/delete-user",
]);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function text(body: unknown, field: string): string {
  const value = (body as Record<string, unknown> | null | undefined)?.[field];
  if (typeof value !== "string") {
    throw new CoreError("error.request.invalid", 400, { field });
  }
  return value;
}

function uuid(value: string, field: string): string {
  if (!UUID.test(value)) {
    throw new CoreError("error.request.invalid", 400, { field });
  }
  return value.toLowerCase();
}

/**
 * Refuses a state-changing request from an origin that is not trusted, the
 * way Better Auth checks its own routes: a request that carries cookies must
 * name a trusted Origin (or Referer), and so must one a browser marks with
 * an Origin or Fetch Metadata. A request with neither cookies nor browser
 * headers has no session to abuse and passes.
 */
async function checkOrigin(auth: Auth, request: FastifyRequest): Promise<void> {
  const { headers } = request;
  const fromBrowser = Boolean(headers.origin || headers["sec-fetch-site"]);
  if (!headers.cookie && !fromBrowser) return;
  const claimed = headers.origin ?? headers.referer ?? "";
  const origin = URL.canParse(claimed) ? new URL(claimed).origin : "";
  const context = await auth.$context;
  if (
    !origin ||
    origin === "null" ||
    !context.isTrustedOrigin(origin, { allowRelativePaths: false })
  ) {
    throw new CoreError("error.request.origin_untrusted", 403);
  }
}

/** Copies Better Auth's response headers, keeping every Set-Cookie. */
function forwardHeaders(headers: Headers, reply: FastifyReply): void {
  for (const cookie of headers.getSetCookie())
    reply.header("set-cookie", cookie);
  headers.forEach((value, key) => {
    if (key !== "set-cookie") reply.header(key, value);
  });
}

/**
 * Better Auth for identity and sessions, and core's routes for setup,
 * organizations, the session's organization and invitations.
 */
export function registerAuth(
  app: FastifyInstance,
  services: AuthServices,
): void {
  const { db, auth, multiTenant } = services;

  /** Guards core's state-changing routes; see `checkOrigin`. */
  const trustedOrigin = {
    preHandler: (request: FastifyRequest) => checkOrigin(auth, request),
  };

  const getSession = (request: FastifyRequest) =>
    auth.api.getSession({ headers: fromNodeHeaders(request.headers) });

  const requireSession = async (request: FastifyRequest) => {
    const session = await getSession(request);
    if (!session) throw new CoreError("error.auth.unauthenticated", 401);
    return session;
  };

  /** The membership check that runs on every organization-scoped request. */
  const requireOrganization = async (
    request: FastifyRequest,
  ): Promise<OrganizationContext> => {
    const session = await requireSession(request);
    const orgId = session.session.activeOrgId;
    if (!orgId) throw new CoreError("error.organization.not_selected", 409);
    const role = await findRole(services, orgId, session.user.id);
    if (!role) {
      await setActiveOrganization(auth, session.session.token, null);
      throw new CoreError("error.organization.not_member", 403);
    }
    return { session, orgId, role };
  };

  /** Signs in with a password just set, and selects the organization. */
  const signIn = async (
    request: FastifyRequest,
    reply: FastifyReply,
    email: string,
    password: string,
    orgId: string,
  ) => {
    const { headers, response } = await auth.api.signInEmail({
      body: { email, password },
      headers: fromNodeHeaders(request.headers),
      returnHeaders: true,
    });
    await setActiveOrganization(auth, response.token, orgId);
    forwardHeaders(headers, reply);
  };

  app.route({
    method: ["GET", "POST"],
    url: "/api/auth/*",
    async handler(request, reply) {
      const url = new URL(request.url, `http://${request.headers.host}`);
      if (REVOKING_ROUTES.has(url.pathname)) {
        try {
          await services.cache.ping();
        } catch (error) {
          services.onCacheError?.("ping", error);
          throw new CoreError("error.service.unavailable", 503);
        }
      }
      // Rate limits are per client address. Replace whatever the client
      // sent with the address Fastify resolved.
      const headers = fromNodeHeaders(request.headers);
      headers.set(CLIENT_IP_HEADER, request.ip);
      const response = await auth.handler(
        new Request(url, {
          method: request.method,
          headers,
          ...(request.body ? { body: JSON.stringify(request.body) } : {}),
        }),
      );
      reply.status(response.status);
      forwardHeaders(response.headers, reply);
      return reply.send(response.body ? await response.text() : null);
    },
  });

  app.get("/api/setup", async () => ({ open: await isSetupOpen(db) }));

  app.post("/api/setup", trustedOrigin, async (request, reply) => {
    const { body } = request;
    const token = text(body, "token");
    const email = text(body, "email");
    const password = text(body, "password");
    const organization = (body as { organization?: unknown }).organization;
    const orgInput = {
      name: text(organization, "name"),
      slug: text(organization, "slug"),
    };

    if (!(await isSetupOpen(db))) {
      throw new CoreError("error.setup.completed", 409);
    }
    if (!(await isSetupToken(db, token))) {
      throw new CoreError("error.setup.token_invalid", 403);
    }
    const userId = await createVerifiedAccount(auth, {
      email,
      name: text(body, "name"),
      password,
    });
    let orgId: string;
    try {
      orgId = await createFirstOrganization(db, token, userId, orgInput);
    } catch (error) {
      await deleteAccount(auth, userId);
      throw error;
    }
    await signIn(request, reply, email, password, orgId);
    return reply.status(201).send({ orgId, userId });
  });

  app.get("/api/organizations", async (request) => {
    const session = await requireSession(request);
    return listOrganizations(db, session.user.id);
  });

  app.post("/api/organizations", trustedOrigin, async (request, reply) => {
    const session = await requireSession(request);
    const orgId = await createOrganization(db, multiTenant, session.user.id, {
      name: text(request.body, "name"),
      slug: text(request.body, "slug"),
    });
    return reply.status(201).send({ orgId });
  });

  app.post(
    "/api/session/organization",
    trustedOrigin,
    async (request, reply) => {
      const session = await requireSession(request);
      const orgId = uuid(text(request.body, "orgId"), "orgId");
      if (!(await findRole(services, orgId, session.user.id))) {
        throw new CoreError("error.organization.not_member", 403);
      }
      await setActiveOrganization(auth, session.session.token, orgId);
      return reply.status(204).send();
    },
  );

  app.get("/api/organizations/current", async (request) => {
    const { orgId, role } = await requireOrganization(request);
    return { orgId, role };
  });

  const requireAdmin = async (request: FastifyRequest) => {
    const context = await requireOrganization(request);
    if (context.role !== "owner" && context.role !== "admin") {
      throw new CoreError("error.permission.denied", 403);
    }
    return context;
  };

  app.post(
    "/api/organizations/current/invitations",
    trustedOrigin,
    async (request, reply) => {
      const { orgId, role, session } = await requireAdmin(request);
      const invitedRole = text(request.body, "role") as Role;
      if (!ROLES.includes(invitedRole)) {
        throw new CoreError("error.invitation.role_invalid", 400);
      }
      if (invitedRole === "owner" && role !== "owner") {
        throw new CoreError("error.permission.denied", 403);
      }
      const created = await createInvitation(
        db,
        {
          orgId,
          email: text(request.body, "email"),
          role: invitedRole,
          invitedBy: session.user.id,
        },
        services.sendInvitation,
      );
      return reply.status(201).send(created);
    },
  );

  // Anyone may leave; an admin may remove only members; an owner may remove
  // anyone. Core checks both roles in the removing transaction.
  app.delete<{ Params: { userId: string } }>(
    "/api/organizations/current/members/:userId",
    trustedOrigin,
    async (request, reply) => {
      const { orgId, session } = await requireOrganization(request);
      await removeMember(
        services,
        orgId,
        session.user.id,
        uuid(request.params.userId, "userId"),
      );
      return reply.status(204).send();
    },
  );

  app.get<{ Querystring: { org?: string; token?: string } }>(
    "/api/invitations/preview",
    async (request) =>
      previewInvitation(
        db,
        text(request.query, "org"),
        text(request.query, "token"),
      ),
  );

  app.post("/api/invitations/accept", trustedOrigin, async (request, reply) => {
    const orgId = text(request.body, "org");
    const token = text(request.body, "token");
    const session = await getSession(request);

    if (session) {
      const role = await acceptInvitation(db, orgId, token, session.user);
      await setActiveOrganization(auth, session.session.token, orgId);
      return { orgId, role };
    }

    // No account yet: create one with the invited email, already verified.
    const { email } = await previewInvitation(db, orgId, token);
    const password = text(request.body, "password");
    let userId: string;
    try {
      userId = await createVerifiedAccount(auth, {
        email,
        name: text(request.body, "name"),
        password,
      });
    } catch (error) {
      if (
        error instanceof CoreError &&
        error.code === "error.account.email_taken"
      ) {
        throw new CoreError("error.invitation.sign_in_required", 409);
      }
      throw error;
    }
    let role: Role;
    try {
      role = await acceptInvitation(db, orgId, token, {
        id: userId,
        email,
        emailVerified: true,
      });
    } catch (error) {
      await deleteAccount(auth, userId);
      throw error;
    }
    await signIn(request, reply, email, password, orgId);
    return reply.status(201).send({ orgId, role });
  });
}
