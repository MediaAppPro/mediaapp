import {
  type Auth,
  CLIENT_IP_HEADER,
  type Cache,
  CoreError,
  type Cooldown,
  type Database,
  type EmailService,
  type ErrorReporter,
  type ModuleWorkspace,
  type NotificationChannel,
  type Role,
  acceptInvitation,
  changeMemberRole,
  createFirstOrganization,
  createInvitation,
  createOrganization,
  createVerifiedAccount,
  declaredPermissions,
  deleteAccount,
  findRole,
  isSetupOpen,
  isSetupToken,
  listInvitations,
  listMemberNames,
  listMembers,
  listOrganizations,
  noopErrorReporter,
  openableWorkspace,
  passPrimaryOwner,
  previewInvitation,
  renewInvitation,
  revokeInvitation,
  removeMember,
  setActiveOrganization,
} from "@mediaapp/core/host";
import type { ZodTypeProvider } from "@fastify/type-provider-zod";
import {
  WORKSPACE_HEADER,
  WORKSPACE_UNAVAILABLE,
  accountRoutes,
} from "@mediaapp/shared";
import { fromNodeHeaders } from "better-auth/node";
import { cleanAuthSuccess, translateAuthError } from "./auth-errors.ts";
import { captureContextOf, tagRequest } from "./error-reporting.ts";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

export interface AuthServices {
  db: Database;
  cache: Cache;
  /** The 32-byte key from `ENCRYPTION_KEY`, for modules' secret settings. */
  encryptionKey: Buffer;
  auth: Auth;
  multiTenant: boolean;
  /** The install's outgoing email. Absent means not configured. */
  email?: EmailService;
  /**
   * The web build this API was deployed with (#49), told only to someone
   * signed in. Absent in development.
   */
  buildId?: string;
  /** Spaces out each owner's test emails. Defaults to one kept in Valkey. */
  testEmailCooldown?: Cooldown;
  /** The channels of notifications. Defaults to `NOTIFICATION_CHANNELS`. */
  notificationChannels?: readonly NotificationChannel[];
  onCacheError?: (operation: string, error: unknown) => void;
  /**
   * Warn when a module's transaction is still open after this many
   * milliseconds. Undefined turns the warning off, as in production.
   */
  slowTransactionMs?: number;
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

export interface Access {
  getSession(request: FastifyRequest): Promise<Session | null>;
  requireSession(request: FastifyRequest): Promise<Session>;
  /** The membership check that runs on every organization-scoped request. */
  requireOrganization(request: FastifyRequest): Promise<OrganizationContext>;
  /**
   * The workspace the request names in its workspace header, once the
   * organization check passed; undefined when it names none.
   */
  requestWorkspace(
    request: FastifyRequest,
    context: OrganizationContext,
  ): Promise<ModuleWorkspace | undefined>;
  /** Refuses a state-changing request from an untrusted origin. */
  checkOrigin(request: FastifyRequest): Promise<void>;
}

/** The session and organization checks shared by core's and modules' routes. */
export function createAccess(services: AuthServices): Access {
  const { auth } = services;

  const getSession = (request: FastifyRequest) =>
    auth.api.getSession({ headers: fromNodeHeaders(request.headers) });

  const requireSession = async (request: FastifyRequest) => {
    const session = await getSession(request);
    if (!session) throw new CoreError("error.auth.unauthenticated", 401);
    tagRequest(request, { user_id: session.user.id });
    return session;
  };

  const requireOrganization = async (
    request: FastifyRequest,
  ): Promise<OrganizationContext> => {
    const session = await requireSession(request);
    const orgId = session.session.activeOrgId;
    if (!orgId) throw new CoreError("error.organization.not_selected", 409);
    tagRequest(request, { org_id: orgId });
    const role = await findRole(services, orgId, session.user.id);
    if (!role) {
      await setActiveOrganization(auth, session.session.token, null);
      throw new CoreError("error.organization.not_member", 403);
    }
    return { session, orgId, role };
  };

  /**
   * The header guard (module contract, section 20). A workspace the user
   * cannot open is refused with one answer, whatever the reason: another
   * organization's, an archived one (for anyone but an owner or admin), one
   * they do not belong to, or an id that names nothing. So the answer never
   * tells whether a workspace exists. The code is the guard's own, not the
   * workspace-admin routes' `error.workspace.not_member`: on it the web app
   * drops its stored choice and loads again without it.
   */
  const requestWorkspace = async (
    request: FastifyRequest,
    { session, orgId }: OrganizationContext,
  ): Promise<ModuleWorkspace | undefined> => {
    const named = request.headers[WORKSPACE_HEADER];
    if (named === undefined) return undefined;
    const workspace =
      typeof named === "string"
        ? await openableWorkspace(services.db, orgId, session.user.id, named)
        : undefined;
    if (!workspace) throw new CoreError(WORKSPACE_UNAVAILABLE, 403);
    return workspace;
  };

  return {
    getSession,
    requireSession,
    requireOrganization,
    requestWorkspace,
    checkOrigin: (request) => checkOrigin(auth, request),
  };
}

/**
 * Copies Better Auth's response headers, keeping every Set-Cookie. The body
 * may be rewritten, so Fastify sets the length itself.
 */
function forwardHeaders(headers: Headers, reply: FastifyReply): void {
  for (const cookie of headers.getSetCookie())
    reply.header("set-cookie", cookie);
  headers.forEach((value, key) => {
    if (key !== "set-cookie" && key !== "content-length") {
      reply.header(key, value);
    }
  });
}

/**
 * Better Auth for identity and sessions, and core's routes for setup,
 * organizations, the session's organization and invitations.
 */
export function registerAuth(
  app: FastifyInstance,
  services: AuthServices,
  errorReporter: ErrorReporter = noopErrorReporter,
): void {
  const { db, auth, multiTenant } = services;
  /** A new organization gets the defaults of these (#105, section 3). */
  const permissions = declaredPermissions(app.modules.modules);

  /**
   * Guards core's state-changing routes; see `checkOrigin`. It runs before
   * validation, so a request from an untrusted origin learns nothing about
   * what the route accepts.
   */
  const trustedOrigin = {
    preValidation: (request: FastifyRequest) => checkOrigin(auth, request),
  };

  const { getSession, requireSession, requireOrganization } =
    createAccess(services);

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
          throw new CoreError(
            "error.service.unavailable",
            503,
            {},
            {
              cause: error,
            },
          );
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
      const text = response.body ? await response.text() : null;
      forwardHeaders(response.headers, reply);
      if (response.status >= 400) {
        const translated = translateAuthError(
          response.status,
          text,
          response.headers.get("x-retry-after"),
        );
        if (translated.unmapped) {
          request.log.warn(
            { betterAuthCode: translated.unmapped, path: url.pathname },
            "Better Auth error without a mapped code",
          );
        }
        if (translated.status >= 500) {
          // Better Auth caught the error itself; only its status is known.
          // Its body is not attached: it can repeat what was sent.
          errorReporter.capture(
            new Error(`Better Auth answered ${response.status}`),
            captureContextOf(request),
          );
        }
        const retryAfter = translated.body.params["retryAfter"];
        if (retryAfter !== undefined) {
          reply.header("retry-after", String(retryAfter));
        }
        // Our body replaces Better Auth's, which may be plain text.
        return reply
          .status(translated.status)
          .type("application/json")
          .send(translated.body);
      }
      reply.status(response.status);
      const json = response.headers
        .get("content-type")
        ?.includes("application/json");
      if (!json || text === null) return reply.send(text);
      const cleaned = cleanAuthSuccess(JSON.parse(text));
      return reply.send(cleaned === null ? text : cleaned);
    },
  });

  const routes = app.withTypeProvider<ZodTypeProvider>();
  const s = accountRoutes;

  routes.route({
    ...s.setupStatus,
    handler: async () => ({ open: await isSetupOpen(db) }),
  });

  routes.route({
    ...s.setup,
    ...trustedOrigin,
    async handler(request, reply) {
      const { token, email, name, password, organization } = request.body;
      const { timeZone, defaultLanguage } = request.body;
      if (!(await isSetupOpen(db))) {
        throw new CoreError("error.setup.completed", 409);
      }
      if (!(await isSetupToken(db, token))) {
        throw new CoreError("error.setup.token_invalid", 403);
      }
      const userId = await createVerifiedAccount(auth, {
        email,
        name,
        password,
      });
      let orgId: string;
      try {
        orgId = await createFirstOrganization(
          db,
          token,
          userId,
          organization,
          permissions,
          { timeZone, defaultLanguage },
        );
      } catch (error) {
        await deleteAccount(auth, userId);
        throw error;
      }
      await signIn(request, reply, email, password, orgId);
      return reply.status(201).send({ orgId, userId });
    },
  });

  routes.route({
    ...s.listOrganizations,
    async handler(request) {
      const session = await requireSession(request);
      return listOrganizations(db, session.user.id);
    },
  });

  routes.route({
    ...s.createOrganization,
    ...trustedOrigin,
    async handler(request, reply) {
      const session = await requireSession(request);
      const orgId = await createOrganization(
        db,
        multiTenant,
        session.user.id,
        request.body,
        permissions,
      );
      return reply.status(201).send({ orgId });
    },
  });

  routes.route({
    ...s.selectOrganization,
    ...trustedOrigin,
    async handler(request, reply) {
      const session = await requireSession(request);
      const { orgId } = request.body;
      if (!(await findRole(services, orgId, session.user.id))) {
        throw new CoreError("error.organization.not_member", 403);
      }
      await setActiveOrganization(auth, session.session.token, orgId);
      return reply.status(204).send();
    },
  });

  routes.route({
    ...s.currentOrganization,
    async handler(request) {
      const { orgId, role } = await requireOrganization(request);
      return { orgId, role };
    },
  });

  /** Email is in addition to the link, and only while it is set up. */
  const emailing = () =>
    services.email?.transport
      ? { encryptionKey: services.encryptionKey }
      : undefined;

  const requireAdmin = async (request: FastifyRequest) => {
    const context = await requireOrganization(request);
    if (context.role !== "owner" && context.role !== "admin") {
      throw new CoreError("error.permission.denied", 403);
    }
    return context;
  };

  routes.route({
    ...s.createInvitation,
    ...trustedOrigin,
    async handler(request, reply) {
      const { orgId, role, session } = await requireAdmin(request);
      if (request.body.role === "owner" && role !== "owner") {
        throw new CoreError("error.permission.denied", 403);
      }
      const created = await createInvitation(
        db,
        {
          orgId,
          email: request.body.email,
          role: request.body.role,
          invitedBy: session.user.id,
          workspace:
            request.body.workspaceId && request.body.workspaceRoleId
              ? {
                  workspaceId: request.body.workspaceId,
                  workspaceRoleId: request.body.workspaceRoleId,
                }
              : undefined,
        },
        emailing(),
      );
      return reply.status(201).send(created);
    },
  });

  // Who may invite sees the pending invitations and where their emails
  // stand; only whether email is set up, never why not.
  routes.route({
    ...s.listInvitations,
    async handler(request) {
      const { orgId } = await requireAdmin(request);
      const invitations = await listInvitations(db, orgId);
      return {
        emailing: emailing() !== undefined,
        invitations: invitations.map(({ createdAt, expiresAt, ...rest }) => ({
          ...rest,
          createdAt: createdAt.toISOString(),
          expiresAt: expiresAt.toISOString(),
        })),
      };
    },
  });

  // Resend and Copy link: a new invitation replaces the old one. Core
  // refuses an invitation to be an owner from anyone but an owner.
  routes.route({
    ...s.renewInvitation,
    ...trustedOrigin,
    async handler(request, reply) {
      const { orgId, role, session } = await requireAdmin(request);
      const by = request.body.by;
      const sending = by === "email" ? emailing() : undefined;
      if (by === "email" && !sending) {
        throw new CoreError("error.email.not_configured", 409);
      }
      const renewed = await renewInvitation(
        db,
        {
          orgId,
          invitationId: request.params.invitationId,
          invitedBy: session.user.id,
          callerRole: role,
        },
        sending,
      );
      return reply.status(201).send(renewed);
    },
  });

  // Core refuses an invitation to be an owner from anyone but an owner.
  routes.route({
    ...s.revokeInvitation,
    ...trustedOrigin,
    async handler(request, reply) {
      const { orgId, role } = await requireAdmin(request);
      await revokeInvitation(db, {
        orgId,
        invitationId: request.params.invitationId,
        callerRole: role,
      });
      return reply.status(204).send();
    },
  });

  // Names and email addresses: for those who manage the organization.
  routes.route({
    ...s.listMembers,
    async handler(request) {
      const { orgId } = await requireAdmin(request);
      const members = await listMembers(db, orgId);
      return {
        members: members.map(({ joinedAt, ...member }) => ({
          ...member,
          joinedAt: joinedAt.toISOString(),
        })),
      };
    },
  });

  // Names only, so that every member can tell who did what, and who the
  // primary owner is.
  routes.route({
    ...s.listMemberNames,
    async handler(request) {
      const { orgId } = await requireOrganization(request);
      return { members: await listMemberNames(db, orgId) };
    },
  });

  // No one grants or touches a role above their own. Core checks both roles
  // in the transaction that changes the role.
  routes.route({
    ...s.changeMemberRole,
    ...trustedOrigin,
    async handler(request) {
      const { orgId, session } = await requireOrganization(request);
      const { userId } = request.params;
      const { role } = request.body;
      await changeMemberRole(services, orgId, session.user.id, userId, role);
      return { userId, role };
    },
  });

  // Core refuses anyone but the primary owner, and anyone who is not an
  // owner in their place, in the transaction that passes the title on.
  routes.route({
    ...s.passPrimaryOwner,
    ...trustedOrigin,
    async handler(request) {
      const { orgId, session } = await requireOrganization(request);
      const { userId } = request.body;
      await passPrimaryOwner(db, orgId, session.user.id, userId);
      return { userId };
    },
  });

  // Anyone may leave but the primary owner; an admin may remove only
  // members; an owner may remove anyone but the primary owner. Core checks both roles in the removing transaction.
  routes.route({
    ...s.removeMember,
    ...trustedOrigin,
    async handler(request, reply) {
      const { orgId, session } = await requireOrganization(request);
      await removeMember(
        services,
        orgId,
        session.user.id,
        request.params.userId,
      );
      return reply.status(204).send();
    },
  });

  routes.route({
    ...s.previewInvitation,
    handler: (request) =>
      previewInvitation(db, request.body.org, request.body.token),
  });

  routes.route({
    ...s.acceptInvitation,
    ...trustedOrigin,
    async handler(request, reply) {
      const { org: orgId, token } = request.body;
      const session = await getSession(request);

      if (session) {
        const role = await acceptInvitation(db, orgId, token, session.user);
        await setActiveOrganization(auth, session.session.token, orgId);
        return reply.status(200).send({ orgId, role });
      }

      // No account yet: create one with the invited email, already verified.
      const { name, password } = request.body;
      const missing = [
        ...(name === undefined ? ["name"] : []),
        ...(password === undefined ? ["password"] : []),
      ];
      if (name === undefined || password === undefined) {
        throw new CoreError("error.request.invalid", 400, {
          issues: missing.map((field) => ({
            in: "body",
            field,
            code: "missing",
          })),
        });
      }
      const { email } = await previewInvitation(db, orgId, token);
      let userId: string;
      try {
        userId = await createVerifiedAccount(auth, { email, name, password });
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
    },
  });
}
