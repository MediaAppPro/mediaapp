// Who is signed in and which organization they work in. The steps between
// opening the app and seeing it: an installation with no account (first-run
// setup), no session (sign in), a session without an organization (choose
// one), and both (the app). An invitation link is a step of its own, with or
// without a session.
import {
  type Bootstrap,
  LOCALES,
  type Role,
  type RouteBody,
  type SessionUser,
  type VisibleWorkspace,
  WORKSPACE_UNAVAILABLE,
  accountRoutes,
  bootstrapRoutes,
  sessionRoutes,
  timeZone,
} from "@mediaapp/shared";
import { type Api, ApiError } from "./api.ts";
import {
  type WorkspaceChoice,
  pickWorkspace,
  workspaceNumberIn,
} from "./workspace-choice.ts";

export interface Organization {
  orgId: string;
  slug: string;
  name: string;
  role: Role;
}

export type SessionState =
  /** The installation has no account yet: first-run setup is open. */
  | { status: "setup" }
  | {
      status: "signed-out";
      /**
       * An error code the sign-in page opens with, when a step before it
       * left the person signed out and they should know why.
       */
      reason?: string;
    }
  /** Signed in, with no organization selected: several to choose from, or none. */
  | {
      status: "organizations";
      user: SessionUser;
      organizations: Organization[];
    }
  | { status: "ready"; user: SessionUser; bootstrap: Bootstrap }
  /**
   * At a link that is for another organization of theirs than the one they
   * work in (`current`, its name): they are asked before anything switches.
   */
  | {
      status: "link-switch";
      user: SessionUser;
      organization: Organization;
      current: string;
    }
  /** At a link that is for an organization they do not belong to. */
  | { status: "link-not-member"; user: SessionUser }
  /**
   * At an invitation link. `invitation` is null when the link is unknown,
   * expired, used or replaced; `user` is who is signed in, if anyone.
   */
  | {
      status: "invitation";
      link: InvitationLink;
      invitation: Invitation | null;
      user: SessionUser | null;
    }
  /**
   * At the invitation page with no link: it was loaded again after the link
   * was taken out of the address.
   */
  | { status: "invitation-reopen" };

/** What an invitation link carries: the organization and a one-time token. */
export interface InvitationLink {
  org: string;
  token: string;
}

/** What a pending invitation offers. */
export interface Invitation {
  email: string;
  role: Role;
  organizationName: string;
}

/** The account an invited person creates; the email is the invited one. */
export interface NewAccount {
  name: string;
  password: string;
}

export interface Credentials {
  email: string;
  password: string;
}

/** What first-run setup asks for. */
export type SetupInput = RouteBody<typeof accountRoutes.setup>;

/** The codes that mean "signed in, but no organization is selected". */
const NO_ORGANIZATION: ReadonlySet<string> = new Set([
  "error.organization.not_selected",
  // The membership ended; the server has cleared the selection.
  "error.organization.not_member",
]);

const UNAUTHENTICATED = "error.auth.unauthenticated";

/**
 * The server opened a session and the browser did not keep it: the next
 * request arrived without one. Usually cookies are blocked for the site.
 */
export const SESSION_NOT_KEPT = "error.session.not_kept";

/**
 * The bootstrap response. A workspace chosen before that the person can no
 * longer open is not a reason to fail: it is read again naming none, and
 * the app settles on another (see `settleWorkspace` in app.tsx).
 */
export async function readBootstrap(
  api: Api,
  workspace?: string | null,
): Promise<Bootstrap> {
  try {
    return await api(
      bootstrapRoutes.getBootstrap,
      workspace === undefined ? {} : { workspace },
    );
  } catch (error) {
    if (
      workspace !== null &&
      error instanceof ApiError &&
      error.code === WORKSPACE_UNAVAILABLE
    ) {
      return api(bootstrapRoutes.getBootstrap, { workspace: null });
    }
    throw error;
  }
}

/** A session with the app open. */
export type ReadySession = Extract<SessionState, { status: "ready" }>;

/**
 * The session in the workspace the person works in (#105, section 7): the
 * one the address names, else this tab's, else the one last used on this
 * device, else the first open one; none for a member in no workspace. The
 * choice is kept, and the bootstrap is read again naming it when the one
 * at hand named another. One that is refused all the same (taken away a
 * moment ago) is left out, without an error page, and the next open one
 * is tried; none when none is left.
 */
export async function settleWorkspace(
  api: Api,
  state: ReadySession,
  choice: WorkspaceChoice,
  pathname: string,
): Promise<ReadySession> {
  const { user, bootstrap } = state;
  const number = workspaceNumberIn(pathname);
  const wanted = {
    ...choice.wanted(user.id),
    ...(number === undefined ? {} : { number }),
  };
  const refused = new Set<string>();
  const left = (list: readonly VisibleWorkspace[]) =>
    list.filter((one) => !refused.has(one.id));
  for (;;) {
    const picked = pickWorkspace(left(bootstrap.workspaces), wanted);
    choice.keep(user.id, picked?.id);
    if (refused.size === 0 && picked?.id === bootstrap.workspace?.id) {
      return state;
    }
    try {
      // With no workspace named, no header is sent, and none is refused.
      const read = await api(bootstrapRoutes.getBootstrap, {
        workspace: picked?.id ?? null,
      });
      return {
        ...state,
        bootstrap: { ...read, workspaces: left(read.workspaces) },
      };
    } catch (error) {
      if (!(picked && error instanceof ApiError)) throw error;
      if (error.code !== WORKSPACE_UNAVAILABLE) throw error;
      refused.add(picked.id);
    }
  }
}

/** The selected organization's bootstrap, or why there is none. */
async function openOrganization(
  api: Api,
): Promise<Bootstrap | "signed-out" | "none"> {
  try {
    return await readBootstrap(api);
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.code === UNAUTHENTICATED) return "signed-out";
      if (NO_ORGANIZATION.has(error.code)) return "none";
    }
    throw error;
  }
}

/** Selects an organization for the session and opens it. */
async function openChosen(
  api: Api,
  user: SessionUser,
  orgId: string,
): Promise<SessionState> {
  await api(accountRoutes.selectOrganization, { body: { orgId } });
  const bootstrap = await readBootstrap(api);
  return { status: "ready", user, bootstrap };
}

/**
 * Selects the organization a person chose and opens it. Each session has
 * its own selection, so a new session starts without one. It rejects only
 * with the server's refusal of the choice itself: once the choice is saved,
 * an organization that does not open is the app failing to load (`failed`),
 * and loading again opens the saved choice without sending it twice.
 */
export async function chooseOrganization(
  api: Api,
  user: SessionUser,
  orgId: string,
): Promise<SessionState | "failed"> {
  await api(accountRoutes.selectOrganization, { body: { orgId } });
  try {
    const bootstrap = await readBootstrap(api);
    return { status: "ready", user, bootstrap };
  } catch {
    return "failed";
  }
}

/**
 * Where the person stands. With a session and no organization selected, the
 * only organization is selected for them; several are left to choose from.
 */
export async function loadSession(api: Api): Promise<SessionState> {
  const [current, opened] = await Promise.all([
    api(sessionRoutes.currentSession),
    openOrganization(api),
  ]);
  if (!current || opened === "signed-out") {
    // Whether setup is open decides between two pages. When that cannot be
    // read, the sign-in page is shown: it works on every installation but
    // a new one, and there a fresh load shows setup.
    const setup = await api(accountRoutes.setupStatus).catch(() => ({
      open: false,
    }));
    return { status: setup.open ? "setup" : "signed-out" };
  }
  const { user } = current;
  if (opened !== "none") return { status: "ready", user, bootstrap: opened };
  const organizations = await api(accountRoutes.listOrganizations);
  const [only] = organizations;
  if (only && organizations.length === 1) {
    return openChosen(api, user, only.orgId);
  }
  return { status: "organizations", user, organizations };
}

/**
 * Where someone signed in stands at a link that names an organization
 * (#206). With none selected, as after signing in, nothing is switched: the
 * link's is selected and opened. With another selected they are asked. One
 * that is not among theirs is not told apart from one that does not exist.
 */
export async function atLinkedOrganization(
  api: Api,
  state: SessionState,
  orgId: string,
): Promise<SessionState> {
  if (state.status !== "ready" && state.status !== "organizations") {
    return state;
  }
  const { user } = state;
  if (state.status === "ready" && state.bootstrap.orgId === orgId) return state;
  const organizations =
    state.status === "organizations"
      ? state.organizations
      : await api(accountRoutes.listOrganizations);
  const organization = organizations.find((one) => one.orgId === orgId);
  if (!organization) return { status: "link-not-member", user };
  if (state.status === "organizations") return openChosen(api, user, orgId);
  const current = state.bootstrap.orgName;
  return { status: "link-switch", user, organization, current };
}

/**
 * Where the person stands after a step that opened a session on the server
 * (signing in, first-run setup, accepting an invitation). The step itself has
 * succeeded and must not be repeated, so what goes wrong from here is not
 * the step's refusal:
 *
 * - the app could not load: `failed`, shown with its own way to try again;
 * - the browser did not keep the session: said in words, since the same
 *   form shown again with no message would look like nothing happened.
 */
export async function afterSessionOpened(
  api: Api,
): Promise<SessionState | "failed"> {
  let state: SessionState;
  try {
    state = await loadSession(api);
  } catch {
    return "failed";
  }
  if (state.status === "signed-out") throw new ApiError(0, SESSION_NOT_KEPT);
  return state;
}

/**
 * Where the person stands, read again for an app that is already open,
 * after a change that went through (a module turned on or off). The change
 * is not undone by a failure here, so this never rejects: when the session
 * cannot be read, what is on screen may no longer be so, and `failed` is
 * the page that offers the fresh load that settles it.
 */
export function rereadSession(api: Api): Promise<SessionState | "failed"> {
  return loadSession(api).catch((): "failed" => "failed");
}

/**
 * Signs in and answers with where the person stands now. It rejects only
 * with the server's refusal of the sign-in itself.
 */
export async function signIn(
  api: Api,
  credentials: Credentials,
): Promise<SessionState | "failed"> {
  await api(sessionRoutes.signIn, { body: credentials });
  return afterSessionOpened(api);
}

/**
 * What setup sends. The token is copied from a log line and often arrives
 * with a space at an end, which the server would take as part of it.
 */
export function setupRequest(input: SetupInput): SetupInput {
  return { ...input, token: input.token.trim() };
}

/**
 * What setup adds for the new organization (#105, PR 13): the language the
 * owner is using and the device's time zone. Each is left out when it is
 * missing or of a shape the request would refuse, so setup never fails
 * because of it; the server starts the organization at `en` or `UTC`.
 */
export function setupPreferences(
  language: string | undefined,
  zone: string | undefined,
): Pick<SetupInput, "timeZone" | "defaultLanguage"> {
  const defaultLanguage = LOCALES.find((one) => one === language);
  const fits = zone !== undefined && timeZone.safeParse(zone).success;
  return {
    ...(defaultLanguage ? { defaultLanguage } : {}),
    ...(fits ? { timeZone: zone } : {}),
  };
}

/**
 * Creates the owner and the first organization. The server signs the owner
 * in and selects the organization, so the answer is a ready session. Setup
 * happens once: it rejects only with the server's refusal of the setup
 * itself, never with what fails after it.
 */
export async function setUp(
  api: Api,
  input: SetupInput,
): Promise<SessionState | "failed"> {
  await api(accountRoutes.setup, { body: setupRequest(input) });
  return afterSessionOpened(api);
}

/** The path of an invitation link, as the server writes it. */
export const INVITATION_PATH = "/invite";

/** Whether an address is the invitation page's, with a link or without. */
export function isInvitationPage(address: { pathname: string }): boolean {
  return address.pathname.replace(/\/+$/, "") === INVITATION_PATH;
}

/**
 * The invitation link in an address, or null when the address holds none.
 * The organization and the token are in the fragment, which the browser
 * never sends; the page sends them only in a request body. A link with a
 * part missing is still a link: it is refused and the page says the
 * invitation is not valid.
 */
export function invitationLinkOf(address: {
  pathname: string;
  hash: string;
}): InvitationLink | null {
  const fragment = address.hash.replace(/^#/, "");
  if (!isInvitationPage(address) || fragment === "") return null;
  const values = new URLSearchParams(fragment);
  return { org: values.get("org") ?? "", token: values.get("token") ?? "" };
}

/** The answers that mean "this link opens no invitation". */
const DEAD_LINK: ReadonlySet<string> = new Set([
  "error.invitation.invalid",
  // A link that was cut short or mistyped.
  "error.request.invalid",
]);

/** Where the person stands at an invitation link. */
export async function loadInvitation(
  api: Api,
  link: InvitationLink,
): Promise<SessionState> {
  const [current, invitation] = await Promise.all([
    api(sessionRoutes.currentSession),
    api(accountRoutes.previewInvitation, { body: link }).catch(
      (error: unknown) => {
        if (error instanceof ApiError && DEAD_LINK.has(error.code)) return null;
        throw error;
      },
    ),
  ]);
  return {
    status: "invitation",
    link,
    invitation,
    user: current?.user ?? null,
  };
}

/**
 * Where the person stands when the page opens: at an invitation, or where
 * their session is. The link's token does not stay in the address bar, the
 * browser's history or anything that copies the address: once the server has
 * answered for the link, `forget` takes it out, and from then on it is only
 * in the page's memory. When the server could not be asked the link stays,
 * so that trying again, which loads the page again, still finds it.
 */
export async function loadStart(
  api: Api,
  address: { pathname: string; hash: string },
  forget: () => void,
): Promise<SessionState> {
  const link = invitationLinkOf(address);
  if (link) {
    const state = await loadInvitation(api, link);
    forget();
    return state;
  }
  if (isInvitationPage(address)) return { status: "invitation-reopen" };
  return loadSession(api);
}

/**
 * Accepts an invitation: for the person signed in, or with `account` for
 * someone new, whose account the server creates and signs in. The server
 * selects the organization that was joined, so the answer is the app. An
 * invitation is accepted once: it rejects only with the server's refusal of
 * the acceptance itself, never with what fails after it. The link is used
 * up by then, so there is no going back to its page:
 *
 * - the app could not load: `failed`, shown with its own way to try again;
 * - the browser did not keep the session: the person is a member now and
 *   signs in, on a sign-in page that says what happened.
 */
export async function acceptInvitation(
  api: Api,
  link: InvitationLink,
  account?: NewAccount,
): Promise<SessionState | "failed"> {
  await api(accountRoutes.acceptInvitation, { body: { ...link, ...account } });
  let state: SessionState;
  try {
    state = await loadSession(api);
  } catch {
    return "failed";
  }
  return state.status === "signed-out"
    ? { status: "signed-out", reason: SESSION_NOT_KEPT }
    : state;
}

/** Signs in as the invited person, then accepts. */
export async function signInToAccept(
  api: Api,
  link: InvitationLink,
  credentials: Credentials,
): Promise<SessionState | "failed"> {
  await api(sessionRoutes.signIn, { body: credentials });
  return acceptInvitation(api, link);
}

/** Refusals that leave the page as it stands: nobody signed in or out. */
const NOTHING_CHANGED: ReadonlySet<string> = new Set([
  "error.auth.invalid_credentials",
  "error.auth.rate_limited",
]);

/**
 * Where the person stands after a refusal at an invitation link. The page
 * may be out of date in more ways than the refusal's code tells: the link
 * may be dead now, they may have signed in before the invitation was
 * refused, or the session the page showed may have ended (the server then
 * calls a bare acceptance an invalid request). So it looks again after
 * every answer the server gave, but for a wrong password and too many
 * tries. Null when there is nothing to look at again.
 */
export async function afterRefusal(
  api: Api,
  link: InvitationLink,
  error: unknown,
): Promise<SessionState | null> {
  // No answer, or nothing was sent.
  if (!(error instanceof ApiError) || error.status === 0) return null;
  if (NOTHING_CHANGED.has(error.code)) return null;
  return loadInvitation(api, link);
}

/**
 * What to tell the person after a refusal at an invitation link. When the
 * page showed them signed in and they no longer are, that is what
 * happened, whatever the server called the request.
 */
export function refusalToShow(
  error: unknown,
  shown: SessionUser | null,
  now: SessionState | null,
): unknown {
  const ended = shown && now?.status === "invitation" && !now.user;
  return ended ? new ApiError(401, UNAUTHENTICATED) : error;
}

/** Ends the session on the server. */
export async function signOut(api: Api): Promise<void> {
  await api(sessionRoutes.signOut);
}
