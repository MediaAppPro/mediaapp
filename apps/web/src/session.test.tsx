// Signing in, choosing an organization and signing out (#52), first-run
// setup (#54) and accepting an invitation (#56). The server is
// a table of answers given to the app in place of `fetch`; React renders to
// a string. What only a browser shows (typing, submitting, focus, the menu)
// is checked by hand in Chrome against the real API.
import {
  LOCALES,
  type Bootstrap,
  type InvitationDelivery,
  type Locale,
  type SessionUser,
  accountRoutes,
  sessionRoutes,
} from "@mediaapp/shared";
import { Dialog } from "@mediaapp/ui";
import { createMemoryHistory } from "@tanstack/react-router";
import { renderToString } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import {
  ApiError,
  INVALID,
  UNAVAILABLE,
  UNEXPECTED,
  UNREACHABLE,
  createApi,
} from "./api.ts";
import {
  type RestorablePage,
  Session,
  open,
  reloadWhenRestored,
} from "./app.tsx";
import {
  EXPLAINED_ERRORS,
  GENERAL_ERROR,
  checkForm,
  errorMessage,
  issueMessage,
  notDownloaded,
} from "./explain.ts";
import notes from "./fixtures/notes/index.ts";
import {
  type Member,
  type PendingInvitation,
  changeMemberRole,
  deliveryOf,
  emailsUnderWay,
  fullLink,
  inviteMember,
  listInvitations,
  listMembers,
  mayPassPrimaryOwner,
  mayRemove,
  passPrimaryOwner,
  nextRead,
  removeMember,
  renewInvitation,
  revokeInvitation,
  reversible,
  rolesToGive,
  rolesToInvite,
} from "./member-admin.ts";
import {
  type ModuleState,
  decideHeldJobs,
  describeModule,
  isAdmin,
  listModules,
  setModuleEnabled,
} from "./module-admin.ts";
import { suggestSlug } from "./pages/setup.tsx";
import { deviceTimeZone } from "./time-zone.ts";
import { createI18n } from "./i18n.ts";
import {
  type Invitation,
  type InvitationLink,
  type Organization,
  SESSION_NOT_KEPT,
  type SessionState,
  acceptInvitation,
  afterRefusal,
  chooseOrganization,
  invitationLinkOf,
  loadStart,
  loadInvitation,
  refusalToShow,
  loadSession,
  rereadSession,
  setUp,
  setupPreferences,
  setupRequest,
  signIn,
  signInToAccept,
  signOut,
} from "./session.ts";
import {
  InvitationForm,
  InvitationMade,
  type MadeInvitation,
} from "./pages/members.tsx";
import { PendingWork } from "./pages/modules.tsx";

const user: SessionUser = {
  id: "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0c01",
  name: "Zainab M.",
  email: "zainab@example.com",
};

const north: Organization = {
  orgId: "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0c12",
  slug: "north-studio",
  name: "North Studio",
  role: "admin",
};
const south: Organization = {
  orgId: "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0c13",
  slug: "south-desk",
  name: "South Desk",
  role: "member",
};

const bootstrap: Bootstrap = {
  orgId: north.orgId,
  orgName: "North Studio",
  role: "admin",
  primaryOwner: false,
  modules: ["notes"],
  permissions: [],
  emailSettings: false,
  workspaces: [],
  workspace: null,
  manageMembersIn: [],
  leadsTeam: false,
  severalWorkspaces: false,
};

const link: InvitationLink = { org: north.orgId, token: "one-time-secret" };
const invitation: Invitation = {
  email: user.email,
  role: "member",
  organizationName: north.name,
};
const PREVIEW = `POST ${accountRoutes.previewInvitation.url}`;
const ACCEPT = `POST ${accountRoutes.acceptInvitation.url}`;

const refused = (code: string, params: Record<string, unknown> = {}) => ({
  code,
  params,
});

type Answer = readonly [status: number, body?: unknown];

interface Call {
  route: string;
  body: unknown;
  headers: Record<string, string>;
  credentials: RequestCredentials | undefined;
}

/**
 * A server that answers each route from a table. A route may have several
 * answers: they are given in turn, and the last one repeats.
 */
function server(table: Record<string, Answer | Answer[]>) {
  const calls: Call[] = [];
  const turns = new Map<string, number>();
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const route = `${init?.method ?? "GET"} ${String(input)}`;
    calls.push({
      route,
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      headers: { ...(init?.headers as Record<string, string>) },
      credentials: init?.credentials,
    });
    const entry = table[route];
    if (!entry) throw new Error(`no answer for ${route}`);
    const answers = (Array.isArray(entry[0]) ? entry : [entry]) as Answer[];
    const turn = turns.get(route) ?? 0;
    turns.set(route, turn + 1);
    const [status, body] = answers[Math.min(turn, answers.length - 1)] ?? [500];
    return new Response(status === 204 ? null : JSON.stringify(body ?? null), {
      status,
    });
  }) as typeof fetch;
  return { api: createApi(fetcher), calls };
}

const GET_SESSION = "GET /api/auth/get-session";
const GET_BOOTSTRAP = "GET /api/organizations/current/bootstrap";
const GET_ORGANIZATIONS = "GET /api/organizations";
const SELECT = "POST /api/session/organization";
const SIGN_IN = "POST /api/auth/sign-in/email";
const SIGN_OUT = "POST /api/auth/sign-out";
const SETUP = "GET /api/setup";

const notSelected: Answer = [409, refused("error.organization.not_selected")];

describe("the API helper", () => {
  it("sends a declared route to the page's origin, as JSON", async () => {
    const { api, calls } = server({ [SIGN_IN]: [200, { user }] });
    const answer = await api(sessionRoutes.signIn, {
      body: { email: "  Zainab@Example.com ", password: "correct horse" },
    });
    // Only what the route declares comes back.
    expect(answer).toEqual({ user });
    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call?.credentials).toBe("same-origin");
    expect(call?.headers["content-type"]).toBe("application/json");
    // The body goes out as the schema leaves it.
    expect(call?.body).toEqual({
      email: "zainab@example.com",
      password: "correct horse",
    });
  });

  it("sends no content type without a body, and fills in the address", async () => {
    const { api, calls } = server({
      [SIGN_OUT]: [200, { success: true }],
      [`DELETE /api/organizations/current/members/${user.id}`]: [204],
      [`GET /api/lookup?org=${north.orgId}&token=a+b%26c`]: [
        200,
        { email: user.email, role: "member", organizationName: north.name },
      ],
    });
    await api(sessionRoutes.signOut);
    expect(calls[0]?.headers["content-type"]).toBeUndefined();
    expect(
      await api(accountRoutes.removeMember, { params: { userId: user.id } }),
    ).toBeUndefined();
    // No declared route takes a query; this one is made up for the test.
    const lookup = {
      method: "GET",
      url: "/api/lookup",
      schema: {
        querystring: accountRoutes.previewInvitation.schema.body,
        response: accountRoutes.previewInvitation.schema.response,
      },
    } as const;
    const preview = await api(lookup, {
      query: { org: north.orgId, token: "a b&c" },
    });
    expect(preview.organizationName).toBe("North Studio");
  });

  it("leaves out a missing query value, and sends no path without its value", async () => {
    const { api, calls } = server({
      [`GET /api/lookup?org=${north.orgId}`]: [400, refused(INVALID)],
      [`DELETE /api/things/${user.id}`]: [204],
    });
    // No declared route takes a query; this one is made up for the test.
    const lookup = {
      method: "GET",
      url: "/api/lookup",
      schema: {
        querystring: accountRoutes.previewInvitation.schema.body,
        response: accountRoutes.previewInvitation.schema.response,
      },
    } as const;
    await expect(
      api(lookup, {
        query: { org: north.orgId, token: undefined as never },
      }),
    ).rejects.toMatchObject({ status: 400 });
    expect(calls.map((call) => call.route)).toEqual([
      `GET /api/lookup?org=${north.orgId}`,
    ]);
    // A path value's name may hold an underscore.
    const thing = {
      ...accountRoutes.removeMember,
      url: "/api/things/:thing_id",
    };
    await api(thing, { params: { thing_id: user.id } as never });
    expect(calls.at(-1)?.route).toBe(`DELETE /api/things/${user.id}`);
    await expect(
      api(accountRoutes.removeMember, { params: {} as never }),
    ).rejects.toMatchObject({ status: 0, code: INVALID });
    expect(calls).toHaveLength(2);
  });

  it("turns a refusal into the server's code and parameters", async () => {
    const { api } = server({
      [SIGN_IN]: [429, refused("error.auth.rate_limited", { retryAfter: 37 })],
    });
    const error = await api(sessionRoutes.signIn, {
      body: { email: user.email, password: "x" },
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      status: 429,
      code: "error.auth.rate_limited",
      params: { retryAfter: 37 },
    });
  });

  it("names the failures that carry no code", async () => {
    const down = createApi((() =>
      Promise.reject(new TypeError("fetch failed"))) as typeof fetch);
    await expect(down(sessionRoutes.currentSession)).rejects.toMatchObject({
      status: 0,
      code: UNREACHABLE,
    });
    const proxy = createApi(
      (async () =>
        new Response("<html>Bad gateway</html>", {
          status: 502,
        })) as typeof fetch,
    );
    await expect(proxy(sessionRoutes.currentSession)).rejects.toMatchObject({
      code: UNAVAILABLE,
    });
    // An answer the route does not declare, and one of the wrong shape.
    const { api } = server({
      [GET_SESSION]: [200, { user: { id: "not-an-id" } }],
      [SIGN_OUT]: [201, {}],
    });
    await expect(api(sessionRoutes.currentSession)).rejects.toMatchObject({
      code: UNEXPECTED,
    });
    await expect(api(sessionRoutes.signOut)).rejects.toMatchObject({
      code: UNEXPECTED,
    });
  });

  it("does not send a body the server would refuse", async () => {
    const { api, calls } = server({});
    const error = await api(sessionRoutes.signIn, {
      body: { email: "not an email", password: "" },
    }).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: INVALID });
    expect((error as ApiError).params["issues"]).toEqual([
      { in: "body", field: "email", code: "invalid_format", format: "email" },
      { in: "body", field: "password", code: "too_short", minimum: 1 },
    ]);
    expect(calls).toHaveLength(0);
  });
});

describe("where a person stands", () => {
  it("is signed out without a session", async () => {
    const { api } = server({
      [GET_SESSION]: [200, null],
      [GET_BOOTSTRAP]: [401, refused("error.auth.unauthenticated")],
      [SETUP]: [200, { open: false }],
    });
    expect(await loadSession(api)).toEqual({ status: "signed-out" });
  });

  it("is at first-run setup while the installation has no account", async () => {
    const { api } = server({
      [GET_SESSION]: [200, null],
      [GET_BOOTSTRAP]: [401, refused("error.auth.unauthenticated")],
      [SETUP]: [200, { open: true }],
    });
    expect(await loadSession(api)).toEqual({ status: "setup" });
  });

  it("keeps the sign-in page when it cannot tell whether setup is open", async () => {
    // Signing in may well work; the load-failed page would hide the form.
    for (const answer of [
      [503, refused("error.service.unavailable")],
      [502, "<html>Bad gateway</html>"],
    ] as const) {
      const { api } = server({
        [GET_SESSION]: [200, null],
        [GET_BOOTSTRAP]: [401, refused("error.auth.unauthenticated")],
        [SETUP]: answer,
      });
      expect(await loadSession(api)).toEqual({ status: "signed-out" });
    }
  });

  it("sets up, and is in the app as the owner", async () => {
    const { api, calls } = server({
      [`POST ${accountRoutes.setup.url}`]: [
        201,
        { orgId: north.orgId, userId: user.id },
      ],
      [GET_SESSION]: [200, { user }],
      [GET_BOOTSTRAP]: [200, { ...bootstrap, role: "owner" }],
    });
    const state = await setUp(api, {
      token: "from-the-log",
      name: " Zainab M. ",
      email: "Zainab@Example.com",
      password: "correct horse",
      organization: { name: "North Studio", slug: "north-studio" },
    });
    expect(state).toMatchObject({ status: "ready", user });
    // Names are trimmed and the email is in lower case, as the schema says.
    expect(calls[0]?.body).toMatchObject({
      name: "Zainab M.",
      email: "zainab@example.com",
    });
  });

  it("sends the setup token without the spaces copied around it", async () => {
    const { api, calls } = server({
      [`POST ${accountRoutes.setup.url}`]: [
        201,
        { orgId: north.orgId, userId: user.id },
      ],
      [GET_SESSION]: [200, { user }],
      [GET_BOOTSTRAP]: [200, bootstrap],
    });
    const input = {
      token: " from-the-log\t\n",
      name: "Zainab M.",
      email: user.email,
      password: "correct horse",
      organization: { name: "North Studio", slug: "north-studio" },
    };
    await setUp(api, input);
    expect(calls[0]?.body).toMatchObject({ token: "from-the-log" });
    // A token of spaces alone is a missing one, and is not sent.
    expect(
      checkForm(
        accountRoutes.setup.schema.body,
        setupRequest({ ...input, token: "   " }),
      ),
    ).toEqual({
      fields: { token: expect.objectContaining({ code: "missing" }) },
    });
  });

  it("sends the owner's language and the device's time zone, when they fit", async () => {
    expect(setupPreferences("ar", "Asia/Riyadh")).toEqual({
      defaultLanguage: "ar",
      timeZone: "Asia/Riyadh",
    });
    // What the request would refuse is left out; the server starts the
    // organization at English and UTC.
    expect(setupPreferences("fr", "")).toEqual({});
    expect(setupPreferences(undefined, "Zone/" + "x".repeat(80))).toEqual({});
    expect(setupPreferences("en", undefined)).toEqual({
      defaultLanguage: "en",
    });
    const input = {
      token: "t",
      name: "Zainab M.",
      email: user.email,
      password: "correct horse",
      organization: { name: "North Studio", slug: "north-studio" },
    };
    expect(
      checkForm(accountRoutes.setup.schema.body, {
        ...input,
        ...setupPreferences("ar", "Mars/Olympus_Mons"),
      }),
    ).toBeUndefined();
  });

  it("reads the device's time zone, or none", () => {
    expect(deviceTimeZone(() => "Asia/Riyadh")).toBe("Asia/Riyadh");
    expect(deviceTimeZone(() => undefined)).toBeUndefined();
    expect(deviceTimeZone(() => "")).toBeUndefined();
    expect(
      deviceTimeZone(() => {
        throw new RangeError("no time zone");
      }),
    ).toBeUndefined();
  });

  it("does not blame a setup that went through for what fails after it", async () => {
    // Setup cannot be sent twice: the second try would be told it is
    // already complete, with the owner signed in all along.
    const { api, calls } = server({
      [`POST ${accountRoutes.setup.url}`]: [
        201,
        { orgId: north.orgId, userId: user.id },
      ],
      [GET_SESSION]: [200, { user }],
      [GET_BOOTSTRAP]: [503, refused("error.service.unavailable")],
    });
    const state = await setUp(api, {
      token: "from-the-log",
      name: "Zainab M.",
      email: user.email,
      password: "correct horse",
      organization: { name: "North Studio", slug: "north-studio" },
    });
    expect(state).toBe("failed");
    expect(calls.filter((call) => call.route.startsWith("POST"))).toHaveLength(
      1,
    );
  });

  it("keeps the server's answer when setup is refused", async () => {
    for (const [status, code] of [
      [403, "error.setup.token_invalid"],
      [409, "error.setup.completed"],
    ] as const) {
      const { api } = server({
        [`POST ${accountRoutes.setup.url}`]: [status, refused(code)],
      });
      await expect(
        setUp(api, {
          token: "stale",
          name: "Zainab M.",
          email: user.email,
          password: "correct horse",
          organization: { name: "North Studio", slug: "north-studio" },
        }),
      ).rejects.toMatchObject({ status, code });
    }
  });

  it("is ready with a session and a selected organization", async () => {
    const { api, calls } = server({
      [GET_SESSION]: [200, { user, session: { id: "s" } }],
      [GET_BOOTSTRAP]: [200, bootstrap],
    });
    expect(await loadSession(api)).toEqual({
      status: "ready",
      user,
      bootstrap,
    });
    expect(calls).toHaveLength(2);
  });

  it("selects the only organization of a new session", async () => {
    const { api, calls } = server({
      [GET_SESSION]: [200, { user }],
      [GET_BOOTSTRAP]: [notSelected, [200, bootstrap]],
      [GET_ORGANIZATIONS]: [200, [north]],
      [SELECT]: [204],
    });
    expect(await loadSession(api)).toEqual({
      status: "ready",
      user,
      bootstrap,
    });
    const select = calls.find((call) => call.route === SELECT);
    expect(select?.body).toEqual({ orgId: north.orgId });
  });

  it("leaves several organizations to choose from, and none to see", async () => {
    for (const organizations of [[north, south], []]) {
      const { api, calls } = server({
        [GET_SESSION]: [200, { user }],
        [GET_BOOTSTRAP]: notSelected,
        [GET_ORGANIZATIONS]: [200, organizations],
      });
      expect(await loadSession(api)).toEqual({
        status: "organizations",
        user,
        organizations,
      });
      expect(calls.some((call) => call.route === SELECT)).toBe(false);
    }
  });

  it("asks again after a membership has ended", async () => {
    const { api } = server({
      [GET_SESSION]: [200, { user }],
      [GET_BOOTSTRAP]: [403, refused("error.organization.not_member")],
      [GET_ORGANIZATIONS]: [200, [north, south]],
    });
    const state = await loadSession(api);
    expect(state.status).toBe("organizations");
  });

  it("fails on anything else, so the app can say it could not load", async () => {
    const { api } = server({
      [GET_SESSION]: [200, { user }],
      [GET_BOOTSTRAP]: [503, refused("error.service.unavailable")],
    });
    await expect(loadSession(api)).rejects.toMatchObject({
      code: UNAVAILABLE,
    });
  });

  it("signs in, then opens the organization", async () => {
    const { api, calls } = server({
      [SIGN_IN]: [200, { user, redirect: false }],
      [GET_SESSION]: [200, { user }],
      [GET_BOOTSTRAP]: [notSelected, [200, bootstrap]],
      [GET_ORGANIZATIONS]: [200, [north]],
      [SELECT]: [204],
    });
    const state = await signIn(api, {
      email: user.email,
      password: "correct horse",
    });
    expect(state).toMatchObject({ status: "ready" });
    expect(calls[0]?.route).toBe(SIGN_IN);
  });

  it("reads the session again for an open app, and never as a refusal", async () => {
    // After a module was turned off: the change stays, whatever this says.
    const fine = server({
      [GET_SESSION]: [200, { user }],
      [GET_BOOTSTRAP]: [200, { ...bootstrap, modules: [] }],
    });
    expect(await rereadSession(fine.api)).toMatchObject({
      status: "ready",
      bootstrap: { modules: [] },
    });
    const down = server({
      [GET_SESSION]: [200, { user }],
      [GET_BOOTSTRAP]: [503, refused("error.service.unavailable")],
    });
    expect(await rereadSession(down.api)).toBe("failed");
  });

  it("does not blame the sign-in for what fails after it", async () => {
    // The password was right and the session exists. Shown as a refusal,
    // each new try would open another session and count against the limit.
    const { api, calls } = server({
      [SIGN_IN]: [200, { user, redirect: false }],
      [GET_SESSION]: [200, { user }],
      [GET_BOOTSTRAP]: [503, refused("error.service.unavailable")],
    });
    const state = await signIn(api, {
      email: user.email,
      password: "correct horse",
    });
    expect(state).toBe("failed");
    expect(calls.filter((call) => call.route === SIGN_IN)).toHaveLength(1);
  });

  it("says so when the browser does not keep the session", async () => {
    const { api } = server({
      [SIGN_IN]: [200, { user, redirect: false }],
      [GET_SESSION]: [200, null],
      [GET_BOOTSTRAP]: [401, refused("error.auth.unauthenticated")],
      [SETUP]: [200, { open: false }],
    });
    await expect(
      signIn(api, { email: user.email, password: "correct horse" }),
    ).rejects.toMatchObject({ code: SESSION_NOT_KEPT });
  });

  it("loads a page again when the browser brings it back as it was", () => {
    const shown: ((event: { persisted: boolean }) => void)[] = [];
    const reload = vi.fn();
    const page: RestorablePage = {
      addEventListener: (_type, listener) => void shown.push(listener),
      location: { reload },
    };
    reloadWhenRestored(page);
    expect(shown).toHaveLength(1);
    // An ordinary load.
    shown[0]?.({ persisted: false });
    expect(reload).not.toHaveBeenCalled();
    // Back, after signing out: the page as it was left.
    shown[0]?.({ persisted: true });
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("keeps the server's answer when sign-in is refused", async () => {
    const { api, calls } = server({
      [SIGN_IN]: [401, refused("error.auth.invalid_credentials")],
    });
    await expect(
      signIn(api, { email: user.email, password: "wrong" }),
    ).rejects.toMatchObject({ code: "error.auth.invalid_credentials" });
    expect(calls).toHaveLength(1);
  });

  it("opens the chosen organization, and signs out", async () => {
    const { api, calls } = server({
      [SELECT]: [204],
      [GET_BOOTSTRAP]: [200, { ...bootstrap, orgId: south.orgId }],
      [SIGN_OUT]: [200, { success: true }],
    });
    const state = await chooseOrganization(api, user, south.orgId);
    expect(state).toMatchObject({ status: "ready", user });
    expect(calls[0]?.body).toEqual({ orgId: south.orgId });
    await signOut(api);
    expect(calls.at(-1)?.route).toBe(SIGN_OUT);
  });

  it("does not ask for a choice again once it is saved", async () => {
    // Shown as a refusal on the list, choosing again would send it twice.
    const { api, calls } = server({
      [SELECT]: [204],
      [GET_BOOTSTRAP]: [503, refused("error.service.unavailable")],
    });
    expect(await chooseOrganization(api, user, south.orgId)).toBe("failed");
    expect(calls.filter((call) => call.route === SELECT)).toHaveLength(1);

    // A choice the server refuses is still the list's to show.
    const gone = server({
      [SELECT]: [403, refused("error.organization.not_member")],
    });
    await expect(
      chooseOrganization(gone.api, user, south.orgId),
    ).rejects.toMatchObject({ code: "error.organization.not_member" });
    expect(gone.calls).toHaveLength(1);
  });
});

describe("an invitation link", () => {
  it("is read from the fragment of the address the server writes", () => {
    const hash = `#org=${link.org}&token=${link.token}`;
    expect(invitationLinkOf({ pathname: "/invite", hash })).toEqual(link);
    expect(invitationLinkOf({ pathname: "/invite/", hash })).toEqual(link);
    // Any other address is not an invitation, whatever it carries.
    expect(invitationLinkOf({ pathname: "/", hash })).toBeNull();
    expect(invitationLinkOf({ pathname: "/invited", hash })).toBeNull();
    // A link cut short is still one; it is refused.
    expect(invitationLinkOf({ pathname: "/invite", hash: "#org=a" })).toEqual({
      org: "a",
      token: "",
    });
    expect(invitationLinkOf({ pathname: "/invite", hash: "" })).toBeNull();
  });

  it("is taken out of the address once the server has answered for it", async () => {
    const address = {
      pathname: "/invite",
      hash: `#org=${link.org}&token=${link.token}`,
    };
    const forget = vi.fn();
    const read = server({
      [GET_SESSION]: [200, null],
      [PREVIEW]: [200, invitation],
    });
    expect(await loadStart(read.api, address, forget)).toMatchObject({
      status: "invitation",
      link,
      invitation,
    });
    expect(forget).toHaveBeenCalledTimes(1);

    // A dead link is as much a secret read; the page says it is not valid.
    const dead = server({
      [GET_SESSION]: [200, null],
      [PREVIEW]: [400, { code: "error.invitation.invalid", params: {} }],
    });
    expect(await loadStart(dead.api, address, forget)).toMatchObject({
      invitation: null,
    });
    expect(forget).toHaveBeenCalledTimes(2);

    // Not read: it stays, so that loading the page again finds it.
    const down = server({
      [GET_SESSION]: [200, null],
      [PREVIEW]: [503, { code: "error.service.unavailable", params: {} }],
    });
    await expect(loadStart(down.api, address, forget)).rejects.toMatchObject({
      status: 503,
    });
    expect(forget).toHaveBeenCalledTimes(2);
  });

  it("asks for the link again when the page is loaded without it", async () => {
    const forget = vi.fn();
    const { api, calls } = server({});
    const state = await loadStart(
      api,
      { pathname: "/invite", hash: "" },
      forget,
    );
    expect(state).toEqual({ status: "invitation-reopen" });
    expect(calls).toHaveLength(0);
    expect(forget).not.toHaveBeenCalled();
    const html = await renderSession(state);
    expect(html).toContain("Open your invitation link again");
    expect(html).toContain("Continue to MediaApp");
    expect(html).not.toContain("not valid");
    expect(await renderSession(state, "ar")).toContain(
      "افتح رابط دعوتك من جديد",
    );
  });

  it("shows what is offered, and who is signed in", async () => {
    const out = server({
      [GET_SESSION]: [200, null],
      [PREVIEW]: [200, invitation],
    });
    expect(await loadInvitation(out.api, link)).toEqual({
      status: "invitation",
      link,
      invitation,
      user: null,
    });
    // Nothing else is asked for: no organization is opened at a link.
    expect(out.calls.map((call) => call.route).sort()).toEqual(
      [GET_SESSION, PREVIEW].sort(),
    );
    // The token goes in the body, never in an address.
    expect(out.calls.find((call) => call.route === PREVIEW)?.body).toEqual(
      link,
    );

    const signedIn = server({
      [GET_SESSION]: [200, { user }],
      [PREVIEW]: [200, invitation],
    });
    expect(await loadInvitation(signedIn.api, link)).toMatchObject({ user });
  });

  it("is dead when the server knows no such invitation, or the link is cut short", async () => {
    for (const code of ["error.invitation.invalid", "error.request.invalid"]) {
      const { api } = server({
        [GET_SESSION]: [200, { user }],
        [PREVIEW]: [400, refused(code)],
      });
      expect(await loadInvitation(api, link)).toEqual({
        status: "invitation",
        link,
        invitation: null,
        user,
      });
    }
  });

  it("fails on anything else, so the app can say it could not load", async () => {
    const { api } = server({
      [GET_SESSION]: [200, null],
      [PREVIEW]: [503, refused("error.service.unavailable")],
    });
    await expect(loadInvitation(api, link)).rejects.toMatchObject({
      code: "error.service.unavailable",
    });
  });

  it("creates the account of someone new, who is then in the organization", async () => {
    const { api, calls } = server({
      [ACCEPT]: [201, { orgId: north.orgId, role: "member" }],
      [GET_SESSION]: [200, { user }],
      [GET_BOOTSTRAP]: [200, { ...bootstrap, role: "member" }],
    });
    const state = await acceptInvitation(api, link, {
      name: " Zainab M. ",
      password: "correct horse",
    });
    expect(state).toMatchObject({ status: "ready", user });
    // The email is not sent: the server takes it from the invitation.
    expect(calls[0]).toMatchObject({
      route: ACCEPT,
      body: { ...link, name: "Zainab M.", password: "correct horse" },
    });
  });

  it("accepts for the person signed in with the link alone", async () => {
    const { api, calls } = server({
      [ACCEPT]: [200, { orgId: north.orgId, role: "member" }],
      [GET_SESSION]: [200, { user }],
      [GET_BOOTSTRAP]: [200, bootstrap],
    });
    expect(await acceptInvitation(api, link)).toMatchObject({
      status: "ready",
    });
    expect(calls[0]?.body).toEqual(link);
  });

  it("signs in first for someone who has an account", async () => {
    const { api, calls } = server({
      [SIGN_IN]: [200, { user }],
      [ACCEPT]: [200, { orgId: north.orgId, role: "member" }],
      [GET_SESSION]: [200, { user }],
      [GET_BOOTSTRAP]: [200, bootstrap],
    });
    const state = await signInToAccept(api, link, {
      email: user.email,
      password: "correct horse",
    });
    expect(state).toMatchObject({ status: "ready" });
    expect(calls.slice(0, 2).map((call) => call.route)).toEqual([
      SIGN_IN,
      ACCEPT,
    ]);

    // A wrong password stops there: nothing is accepted.
    const wrong = server({
      [SIGN_IN]: [401, refused("error.auth.invalid_credentials")],
    });
    await expect(
      signInToAccept(wrong.api, link, { email: user.email, password: "no" }),
    ).rejects.toMatchObject({ code: "error.auth.invalid_credentials" });
    expect(wrong.calls).toHaveLength(1);
  });

  it("does not blame a join that went through for what fails after it", async () => {
    // The invitation is used: a second try would be told it is not valid.
    const { api, calls } = server({
      [ACCEPT]: [201, { orgId: north.orgId, role: "member" }],
      [GET_SESSION]: [200, { user }],
      [GET_BOOTSTRAP]: [503, refused("error.service.unavailable")],
    });
    const state = await acceptInvitation(api, link, {
      name: "Zainab M.",
      password: "correct horse",
    });
    expect(state).toBe("failed");
    expect(calls.filter((call) => call.route === ACCEPT)).toHaveLength(1);
  });

  it("leaves a used link for the sign-in page when the session was not kept", async () => {
    // Accepted, then no session: back on the link's page, the next try
    // would be told the invitation is not valid.
    const { api, calls } = server({
      [ACCEPT]: [201, { orgId: north.orgId, role: "member" }],
      [GET_SESSION]: [200, null],
      [GET_BOOTSTRAP]: [401, refused("error.auth.unauthenticated")],
      [SETUP]: [200, { open: false }],
    });
    const state = await acceptInvitation(api, link, {
      name: "Zainab M.",
      password: "correct horse",
    });
    expect(state).toEqual({ status: "signed-out", reason: SESSION_NOT_KEPT });
    expect(calls.filter((call) => call.route === ACCEPT)).toHaveLength(1);

    // The sign-in page opens with the reason, in the language shown.
    const html = await renderSession(state);
    expect(html).toMatch(/<h1[^>]*>Sign in<\/h1>/);
    expect(tagWith(html, 'role="alert"')).not.toBe("");
    expect(html).toContain("this browser did not keep the session");
    expect(await renderSession({ status: "signed-out" })).not.toContain(
      'role="alert"',
    );
  });

  it("looks again after the server refuses, but for a wrong password", async () => {
    // Signed in, then refused: the page must know both.
    const dead = server({
      [GET_SESSION]: [200, { user }],
      [PREVIEW]: [400, refused("error.invitation.invalid")],
    });
    expect(
      await afterRefusal(
        dead.api,
        link,
        new ApiError(400, "error.invitation.invalid"),
      ),
    ).toEqual({ status: "invitation", link, invitation: null, user });

    // The session the page showed has ended: the server calls the bare
    // acceptance an invalid request. So does a failure after signing in.
    const ended = server({
      [GET_SESSION]: [200, null],
      [PREVIEW]: [200, invitation],
    });
    for (const error of [
      new ApiError(400, INVALID),
      new ApiError(401, "error.auth.unauthenticated"),
      new ApiError(503, UNAVAILABLE),
    ]) {
      expect(await afterRefusal(ended.api, link, error)).toEqual({
        status: "invitation",
        link,
        invitation,
        user: null,
      });
    }

    // Nothing changed, or the server gave no answer: nothing is asked.
    const before = ended.calls.length;
    for (const error of [
      new ApiError(401, "error.auth.invalid_credentials"),
      new ApiError(429, "error.auth.rate_limited", { retryAfter: 30 }),
      new ApiError(0, UNREACHABLE),
      // Refused by the form's own check, before anything was sent.
      new ApiError(0, INVALID),
      new Error("anything"),
    ]) {
      expect(await afterRefusal(ended.api, link, error)).toBeNull();
    }
    expect(ended.calls).toHaveLength(before);
  });

  it("says the session has ended when that is what the refusal means", () => {
    const refusal = new ApiError(400, INVALID);
    const signedOut: SessionState = {
      status: "invitation",
      link,
      invitation,
      user: null,
    };
    expect(refusalToShow(refusal, user, signedOut)).toMatchObject({
      code: "error.auth.unauthenticated",
    });
    // Still signed in, never signed in, or nothing new is known: as it was.
    expect(refusalToShow(refusal, user, { ...signedOut, user })).toBe(refusal);
    expect(refusalToShow(refusal, null, signedOut)).toBe(refusal);
    expect(refusalToShow(refusal, user, null)).toBe(refusal);
  });
});

/** The opening tag of the first element that carries `attribute`. */
function tagWith(html: string, attribute: string): string {
  const [tag = ""] =
    new RegExp(`<[a-z]+ (?:[^>]* )?${attribute}[^>]*>`).exec(html) ?? [];
  return tag;
}

/** The page on the sheet, without the rail around it. */
function sheet(html: string): string {
  const [, main = ""] = /<main[^>]*>(.*)<\/main>/s.exec(html) ?? [];
  return main;
}

async function renderSession(
  initial: SessionState | "failed",
  locale: Locale = "en",
  path = "/",
  table: Parameters<typeof server>[0] = {},
) {
  const options = {
    i18n: await createI18n(locale, [notes]),
    modules: [notes],
    api: server(table).api,
    history: createMemoryHistory({ initialEntries: [path] }),
  };
  return renderToString(
    <Session {...options} initial={await open(options, initial)} />,
  );
}

describe("the pages before the app", () => {
  it("asks for an email and a password without a session", async () => {
    const html = await renderSession({ status: "signed-out" });
    expect(html).toMatch(/<h1[^>]*>Sign in<\/h1>/);
    expect(html).toContain("<form");
    // Each control is named by its label, and a password manager can tell
    // which is which.
    const email = tagWith(html, 'type="email"');
    expect(email).toContain('autoComplete="username"');
    expect(email).toContain('name="email"');
    const password = tagWith(html, 'type="password"');
    expect(password).toContain('autoComplete="current-password"');
    for (const [control, label] of [
      [email, "Email"],
      [password, "Password"],
    ] as const) {
      const [, id] = /id="([^"]+)"/.exec(control) ?? [];
      expect(id).toBeTruthy();
      expect(html).toMatch(new RegExp(`for="${id}"[^>]*>${label}</label>`));
    }
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*>Sign in<\/button>/);
    expect(html).toContain('aria-label="Show password"');
    // Not the app: no rail.
    expect(html).not.toContain("<aside");
  });

  it("is in Arabic too, with the other language one press away", async () => {
    const arabic = await renderSession({ status: "signed-out" }, "ar");
    expect(arabic).toMatch(/<h1[^>]*>تسجيل الدخول<\/h1>/);
    expect(arabic).toContain(">كلمة المرور</label>");
    // An address and a password are written left to right in Arabic too.
    expect(tagWith(arabic, 'type="email"')).toContain('dir="ltr"');
    expect(tagWith(arabic, 'type="password"')).toContain('dir="ltr"');
    expect(arabic).toMatch(/<button[^>]*lang="en"[^>]*>English<\/button>/);
    const english = await renderSession({ status: "signed-out" });
    expect(english).toMatch(/<button[^>]*lang="ar"[^>]*>العربية<\/button>/);
  });

  it("asks for the setup token, the owner and the organization", async () => {
    const html = await renderSession({ status: "setup" });
    expect(html).toMatch(/<h1[^>]*>Set up MediaApp<\/h1>/);
    // Where the token is found, tied to its field.
    expect(html).toContain("Printed in the API&#x27;s log when it starts.");
    const names = [...html.matchAll(/<input[^>]* name="([^"]+)"/g)].map(
      ([, name]) => name,
    );
    expect(names).toEqual([
      "token",
      "name",
      "email",
      "password",
      "organization.name",
      "organization.slug",
    ]);
    // A new password, which a password manager offers to save.
    const password = tagWith(html, 'type="password"');
    expect(password).toContain('autoComplete="new-password"');
    expect(tagWith(html, 'name="token"')).toContain('autoComplete="off"');
    expect(html.match(/<legend/g)).toHaveLength(2);
    expect(html).toMatch(
      /<button[^>]*type="submit"[^>]*>Create account and organization</,
    );
    // The password's least length is the request's own.
    expect(html).toContain("At least 8 characters.");
    const arabic = await renderSession({ status: "setup" }, "ar");
    expect(arabic).toMatch(/<h1[^>]*>إعداد MediaApp<\/h1>/);
    expect(arabic).toContain("8 أحرف على الأقل.");
    expect(tagWith(arabic, 'name="organization.slug"')).toContain('dir="ltr"');
  });

  it("suggests a short name from the organization's name", () => {
    expect(suggestSlug("North Studio")).toBe("north-studio");
    expect(suggestSlug("  Café & Média — 24/7 ")).toBe("cafe-media-24-7");
    // Nothing to suggest for a name with no Latin letters or digits.
    expect(suggestSlug("استوديو الشمال")).toBe("");
    const long = suggestSlug("a".repeat(62) + " b c");
    expect(long).toHaveLength(62);
    // Letters no decomposition takes apart are spelled as they are typed.
    expect(suggestSlug("Søren Łódź Straße Æon")).toBe(
      "soren-lodz-strasse-aeon",
    );
    // Every suggestion is a short name the server accepts, or empty.
    for (const name of ["North Studio", "x--y", "-a-", "A.B.C"]) {
      expect(
        checkForm(accountRoutes.setup.schema.body.shape.organization, {
          name,
          slug: suggestSlug(name),
        }),
      ).toBeUndefined();
    }
  });

  it("shows an invitation and asks someone new for a name and a password", async () => {
    const html = await renderSession({
      status: "invitation",
      link,
      invitation,
      user: null,
    });
    expect(html).toMatch(/<h1[^>]*>Join North Studio<\/h1>/);
    expect(html).toContain(
      "You have been invited to this organization as Member.",
    );
    // The invited address is shown and cannot be changed; a password
    // manager stores the new password with it.
    const email = tagWith(html, 'name="email"');
    expect(email).toContain(`value="${invitation.email}"`);
    expect(email).toMatch(/readOnly=""|readonly=""/);
    expect(email).toContain('autoComplete="username"');
    expect(tagWith(html, 'name="name"')).toContain('autoComplete="name"');
    expect(tagWith(html, 'type="password"')).toContain(
      'autoComplete="new-password"',
    );
    expect(html).toMatch(
      /<button[^>]*type="submit"[^>]*>Create account and join</,
    );
    expect(html).toMatch(/<button[^>]*>I already have an account<\/button>/);
    // The token is nowhere on the page.
    expect(html).not.toContain(link.token);

    const arabic = await renderSession(
      { status: "invitation", link, invitation, user: null },
      "ar",
    );
    expect(arabic).toMatch(/<h1[^>]*>الانضمام إلى North Studio<\/h1>/);
    expect(arabic).toContain("دُعيت إلى هذه المؤسسة بدور: عضو.");
    expect(tagWith(arabic, 'name="email"')).toContain('dir="ltr"');
  });

  it("asks the invited person, signed in, for one press", async () => {
    const html = await renderSession({
      status: "invitation",
      link,
      invitation: { ...invitation, email: "Zainab@Example.com" },
      user,
    });
    expect(html).toMatch(/<button[^>]*>Accept invitation<\/button>/);
    expect(html).toMatch(/<button[^>]*>Sign out<\/button>/);
    expect(html).not.toContain("<form");
  });

  it("names both addresses when someone else is signed in", async () => {
    const html = await renderSession({
      status: "invitation",
      link,
      invitation: { ...invitation, email: "omar@example.com" },
      user,
    });
    expect(html).toMatch(
      /This invitation is for(?:<!-- -->| )*<bdi[^>]*>omar@example.com</,
    );
    expect(html).toMatch(
      /You are signed in as(?:<!-- -->| )*<bdi[^>]*>zainab@example.com</,
    );
    expect(html).toMatch(/<button[^>]*>Sign out<\/button>/);
    expect(html).not.toContain("Accept invitation");
    expect(html).not.toContain("<form");
  });

  it("says so when the link opens no invitation, without saying why", async () => {
    for (const current of [user, null]) {
      const html = await renderSession({
        status: "invitation",
        link,
        invitation: null,
        user: current,
      });
      expect(html).toMatch(/<h1[^>]*>This invitation is not valid<\/h1>/);
      expect(html).toMatch(/<button[^>]*>Continue to MediaApp<\/button>/);
      expect(html).not.toContain("<form");
    }
  });

  it("lists the organizations to choose from, with the role in each", async () => {
    const html = await renderSession({
      status: "organizations",
      user,
      organizations: [north, south],
    });
    expect(html).toMatch(/<h1[^>]*>Choose an organization<\/h1>/);
    expect(html).toContain("zainab@example.com");
    expect(html).toMatch(/North Studio<\/div><p[^>]*>Admin<\/p>/);
    expect(html).toMatch(/South Desk<\/div><p[^>]*>Member<\/p>/);
    expect(html.match(/role="listitem"/g)).toHaveLength(2);
    expect(html).toMatch(/<button[^>]*>Sign out<\/button>/);
  });

  it("says so when the account belongs to no organization", async () => {
    const html = await renderSession({
      status: "organizations",
      user,
      organizations: [],
    });
    expect(html).toMatch(/<h1[^>]*>No organization<\/h1>/);
    expect(html).toContain("not a member of any organization");
    expect(html).not.toContain('role="listitem"');
    expect(html).toMatch(/<button[^>]*>Sign out<\/button>/);
  });

  it("offers to try again when it could not load", async () => {
    const html = await renderSession("failed");
    expect(html).toContain("MediaApp could not load. Try again.");
    expect(html).toMatch(/<button[^>]*>Try again<\/button>/);
    // No guess at the reason: the connection is named only when it is it.
    expect(html).not.toContain("connection");
  });

  it("says why it could not load, where the server said so", async () => {
    const options = {
      i18n: await createI18n("en", [notes]),
      modules: [notes],
      api: server({}).api,
    };
    const said = async (error: unknown) =>
      renderToString(
        <Session {...options} initial={await open(options, "failed", error)} />,
      );
    expect(await said(new ApiError(503, UNAVAILABLE))).toContain(
      "MediaApp could not load. The service is not available right now.",
    );
    expect(await said(new ApiError(0, UNREACHABLE))).toContain(
      "Check your connection",
    );
  });

  it("names the connection when a part of the app did not arrive", async () => {
    // As each browser says it, and Vite for a page's styles.
    for (const text of [
      "Failed to fetch dynamically imported module: https://x.example/a.js",
      "error loading dynamically imported module: https://x.example/a.js",
      "Importing a module script failed.",
      "Unable to preload CSS for /assets/a.css",
    ]) {
      for (const [locale, sentence] of [
        ["en", "Check your connection"],
        ["ar", "تحقّق من اتصالك"],
      ] as const) {
        const options = {
          i18n: await createI18n(locale, [notes]),
          modules: [notes],
          api: server({}).api,
        };
        const initial = await open(options, "failed", new TypeError(text));
        const html = renderToString(<Session {...options} initial={initial} />);
        expect(html).toContain(sentence);
        expect(html).not.toContain(text);
      }
    }
    // A fault in the app is not the connection's.
    expect(notDownloaded(new TypeError("x is undefined"))).toBe(false);
    expect(notDownloaded("Importing a module script failed.")).toBe(false);
  });

  it("opens the app at the address that was asked for", async () => {
    const html = await renderSession(
      { status: "ready", user, bootstrap },
      "en",
      "/notes/list",
    );
    expect(html).toContain("<aside");
    expect(tagWith(html, 'aria-current="page"')).toContain(
      'aria-label="Notes"',
    );
    expect(html).not.toContain("<form");
  });
});

/** Arabic-Indic and Persian digits: never shown, in any language. */
const OTHER_DIGITS = /[٠-٩۰-۹]/;

const MODULES = "GET /api/organizations/current/modules";
const idle = { expire: 0, resume: 0, hold: 0 };
const states: ModuleState[] = [
  { id: "notes", enabled: true, parked: { expire: 0, resume: 0, hold: 3 } },
  // Installed on the server only: no web package, so no messages.
  { id: "archive", enabled: false, parked: { expire: 2, resume: 1, hold: 0 } },
];
const ready = (role: Bootstrap["role"]): SessionState => ({
  status: "ready",
  user,
  bootstrap: { ...bootstrap, role, primaryOwner: role === "owner" },
});

describe("a link that names an organization", () => {
  /** The page of `org`, as the link in an email names it. */
  const linkTo = (org: string) => `/notes/list?a=1&org=${org}#end`;

  /** Opens the app at a link, as the page does, and what it asked for. */
  async function openLink(
    table: Parameters<typeof server>[0],
    path: string,
    locale: Locale = "en",
  ) {
    const { api, calls } = server(table);
    const history = createMemoryHistory({ initialEntries: [path] });
    const options = {
      i18n: await createI18n(locale, [notes]),
      modules: [notes],
      api,
      history,
    };
    const show = async (state: SessionState | "failed") => {
      const opened = await open(options, state);
      const html = renderToString(<Session {...options} initial={opened} />);
      return { opened, html: html.replace(/[\u2068\u2069]/g, "") };
    };
    const shown = await show(await loadStart(api, history.location, () => {}));
    const sentTo = (route: string) =>
      calls.filter((call) => call.route === route).map((call) => call.body);
    return { api, history, show, sentTo, ...shown };
  }

  const inNorth = {
    [GET_SESSION]: [200, { user }] as Answer,
    [GET_BOOTSTRAP]: [200, bootstrap] as Answer,
    [GET_ORGANIZATIONS]: [200, [north, south]] as Answer,
  };
  const inSouth = { ...bootstrap, orgId: south.orgId, orgName: south.name };

  it("opens its page in the organization the person works in", async () => {
    const at = await openLink(inNorth, linkTo(north.orgId));
    expect(at.opened.state).toMatchObject({ status: "ready" });
    // The name has done its work; the rest of the address stays.
    expect(at.history.location.href).toBe("/notes/list?a=1#end");
    expect(at.sentTo(GET_ORGANIZATIONS)).toHaveLength(0);
    expect(at.sentTo(SELECT)).toHaveLength(0);
  });

  it("asks before it switches to another of theirs, then opens the page", async () => {
    const path = linkTo(south.orgId);
    const at = await openLink(
      {
        ...inNorth,
        [GET_BOOTSTRAP]: [
          [200, bootstrap],
          [200, inSouth],
        ],
        [SELECT]: [204],
      },
      path,
    );
    expect(at.opened.router).toBeNull();
    expect(at.html).toMatch(/<h1[^>]*>Switch to South Desk\?<\/h1>/);
    expect(at.html).toContain("You are working in North Studio.");
    // Nothing has switched, and loading again asks again.
    expect(at.sentTo(SELECT)).toHaveLength(0);
    expect(at.history.location.href).toBe(path);

    const chosen = await chooseOrganization(at.api, user, south.orgId);
    const { opened } = await at.show(chosen);
    expect(at.sentTo(SELECT)).toEqual([{ orgId: south.orgId }]);
    expect(opened.state).toMatchObject({
      status: "ready",
      bootstrap: { orgId: south.orgId },
    });
    expect(at.history.location.href).toBe("/notes/list?a=1#end");
  });

  it("asks in Arabic", async () => {
    const { html } = await openLink(inNorth, linkTo(south.orgId), "ar");
    expect(html).toContain("هل تريد الانتقال إلى South Desk؟");
    expect(html).toContain("أنت تعمل الآن في North Studio.");
  });

  it("says so to someone who does not belong to it, and shows nothing of it", async () => {
    // Unknown to the server, or cut short: all three read the same.
    for (const org of [south.orgId, user.id, "0198f2c4"]) {
      const at = await openLink(
        { ...inNorth, [GET_ORGANIZATIONS]: [200, [north]] },
        linkTo(org),
      );
      expect(at.opened.state).toEqual({ status: "link-not-member", user });
      expect(at.html).toMatch(
        /<h1[^>]*>This link is for another organization<\/h1>/,
      );
      expect(at.html).toContain("This account is not a member of it.");
      expect(at.html).toContain(user.email);
      expect(at.html).not.toContain(org);
      expect(at.html).not.toContain("South Desk");
      expect(at.sentTo(SELECT)).toHaveLength(0);
    }
  });

  describe("opened by someone signed out", () => {
    const signedOut: Answer = [401, refused("error.auth.unauthenticated")];
    const signingIn = (organizations: Organization[], then: Answer[]) => ({
      [GET_SESSION]: [
        [200, null],
        [200, { user }],
      ] as Answer[],
      [GET_BOOTSTRAP]: [signedOut, notSelected, ...then],
      [SETUP]: [200, { open: false }] as Answer,
      [SIGN_IN]: [200, { user }] as Answer,
      [GET_ORGANIZATIONS]: [200, organizations] as Answer,
      [SELECT]: [204] as Answer,
    });
    const credentials = { email: user.email, password: "correct horse" };

    it("opens in its organization after they sign in", async () => {
      const path = linkTo(south.orgId);
      const at = await openLink(
        signingIn([north, south], [[200, inSouth]]),
        path,
      );
      expect(at.html).toMatch(/<h1[^>]*>Sign in<\/h1>/);
      expect(at.history.location.href).toBe(path);

      const { opened } = await at.show(await signIn(at.api, credentials));
      // No organization was selected, so there is nothing to ask about.
      expect(opened.state).toMatchObject({
        status: "ready",
        bootstrap: { orgId: south.orgId },
      });
      expect(at.sentTo(SELECT)).toEqual([{ orgId: south.orgId }]);
      expect(at.history.location.href).toBe("/notes/list?a=1#end");
    });

    it("says so after they sign in, when they do not belong to it", async () => {
      const other = { ...south, orgId: user.id, name: "East Desk" };
      // With one organization, which is opened for them, and with several.
      for (const theirs of [[north], [north, other]]) {
        const at = await openLink(
          signingIn(theirs, [[200, bootstrap]]),
          linkTo(south.orgId),
        );
        const shown = await at.show(await signIn(at.api, credentials));
        expect(shown.opened.state).toEqual({ status: "link-not-member", user });
        expect(at.sentTo(SELECT)).not.toContainEqual({ orgId: south.orgId });
      }
    });
  });

  it("without one, as in an older email, opens as before", async () => {
    for (const path of ["/notes/list?a=1#end", "/notes/list?org="]) {
      const at = await openLink(inNorth, path);
      expect(at.opened.state).toMatchObject({
        status: "ready",
        bootstrap: { orgId: north.orgId },
      });
      expect(at.history.location.href).toBe(path);
      expect(at.sentTo(GET_ORGANIZATIONS)).toHaveLength(0);
    }
    // With several to choose from, the choice is still theirs.
    const several = await openLink(
      { ...inNorth, [GET_BOOTSTRAP]: notSelected },
      "/notes/list",
    );
    expect(several.opened.state).toMatchObject({ status: "organizations" });
  });
});

describe("the modules page", () => {
  it("is not for an owner or admin who is not the primary owner", async () => {
    const other: SessionState = {
      status: "ready",
      user,
      bootstrap: { ...bootstrap, role: "owner", primaryOwner: false },
    };
    for (const state of [other, ready("admin")]) {
      const html = await renderSession(state, "en", "/settings/modules", {
        [MODULES]: [200, { modules: states }],
      });
      expect(html).toMatch(/<h1[^>]*>Page not found<\/h1>/);
      expect(html).not.toContain('href="/settings/modules"');
    }
  });

  it("tells owners and admins from members", () => {
    expect(isAdmin("owner")).toBe(true);
    expect(isAdmin("admin")).toBe(true);
    expect(isAdmin("member")).toBe(false);
  });

  it("lists, switches and decides through the declared routes", async () => {
    const { api, calls } = server({
      [MODULES]: [200, { modules: states }],
      [`PUT ${MODULES.slice(4)}/notes`]: [
        200,
        { id: "notes", enabled: false, parked: idle },
      ],
      [`POST ${MODULES.slice(4)}/notes/held-jobs`]: [200, { count: 3 }],
    });
    expect(await listModules(api)).toEqual(states);
    expect(await setModuleEnabled(api, "notes", false)).toMatchObject({
      enabled: false,
    });
    expect(calls[1]?.body).toEqual({ enabled: false });
    // All held jobs of the module: no list of ids is sent.
    expect(await decideHeldJobs(api, "notes", "release")).toBe(3);
    expect(calls[2]?.body).toEqual({ action: "release" });
  });

  it("keeps the server's answer when a change is refused", async () => {
    const { api } = server({
      [`PUT ${MODULES.slice(4)}/notes`]: [
        403,
        refused("error.permission.denied"),
      ],
    });
    await expect(setModuleEnabled(api, "notes", true)).rejects.toMatchObject({
      code: "error.permission.denied",
    });
  });

  it("names a module from its own messages, or by its id", async () => {
    const i18n = await createI18n("ar", [notes]);
    await i18n.loadNamespaces(["notes"]);
    expect(describeModule(i18n.t, "notes")).toEqual({
      name: "الملاحظات",
      description: "ملاحظات قصيرة للفريق.",
    });
    expect(describeModule(i18n.t, "archive")).toEqual({ name: "archive" });
  });

  it("shows each installed module with its state and the work kept", async () => {
    const html = await renderSession(
      ready("owner"),
      "en",
      "/settings/modules",
      {
        [MODULES]: [200, { modules: states }],
      },
    );
    expect(html).toMatch(/<h1[^>]*>Modules<\/h1>/);
    expect(html.match(/role="listitem"/g)).toHaveLength(2);
    // On, named by its own messages, with held jobs waiting for a decision.
    const [on = "", off = ""] = html.split('role="listitem"').slice(1);
    expect(on).toContain("Short notes for the team.");
    expect(on).toMatch(/role="switch"[^>]*aria-checked="true"/);
    expect(on).toContain("3 jobs held");
    expect(on).toMatch(/<button[^>]*>Run held jobs<\/button>/);
    expect(on).toMatch(/<button[^>]*>Discard<\/button>/);
    // The switch is named by the module's name.
    const [, title] = /<div[^>]*id="([^"]+)"[^>]*>Notes<\/div>/.exec(on) ?? [];
    expect(title).toBeTruthy();
    expect(on).toContain(`aria-labelledby="${title}"`);
    // Off, shown by its id, with what was kept; nothing to decide while off.
    expect(off).toContain(">archive<");
    expect(off).toMatch(/role="switch"[^>]*aria-checked="false"/);
    expect(off).toContain("1 job to resume · 2 jobs to expire");
    expect(off).not.toContain("Run held jobs");
    // The rail leads to the settings, and the settings lead here.
    // The rail's entry leads to the settings' first page, and is marked on
    // every page of the settings.
    const rail = tagWith(html, 'aria-label="Settings"');
    expect(rail).toContain('href="/settings/members"');
    expect(rail).toContain('aria-current="page"');
    const nav = sheet(html);
    expect(tagWith(nav, 'href="/settings/modules"')).toContain(
      'aria-current="page"',
    );
    expect(tagWith(nav, 'href="/settings/members"')).not.toContain(
      "aria-current",
    );
  });

  it("says how much work is kept before a module is turned off", async () => {
    const said = async (
      locale: Locale,
      parked: { expire: number; resume: number; hold: number },
    ) =>
      renderToString(
        <I18nextProvider i18n={await createI18n(locale, [notes])}>
          <PendingWork parked={parked} />
        </I18nextProvider>,
      );
    const none = await said("en", { expire: 0, resume: 0, hold: 0 });
    expect(none).toContain("No work is kept for this module now.");
    expect(none).not.toContain("<li");

    // One line for each kind that has work, counted in words that fit.
    const some = await said("en", { expire: 0, resume: 1, hold: 3 });
    expect(some).toContain("Kept for this module now:");
    expect(some.match(/<li/g)).toHaveLength(2);
    expect(some).toContain("3 jobs held for your decision");
    expect(some).toContain("1 job that continues when the module is on again");
    expect(some).not.toContain("expire");

    // Arabic has its own word forms for one, two, a few and many.
    const arabic = await said("ar", { expire: 11, resume: 2, hold: 3 });
    expect(arabic).toContain("3 مهام معلّقة تنتظر قرارك");
    expect(arabic).toContain("مهمتان تُستأنفان عند تشغيل الوحدة من جديد");
    expect(arabic).toContain("11 مهمة تنتهي صلاحيتها إذا بقيت الوحدة موقوفة");
    expect(arabic).not.toMatch(OTHER_DIGITS);
  });

  it("says so when no module is installed, in Arabic too", async () => {
    const table = { [MODULES]: [200, { modules: [] }] as const };
    const html = await renderSession(
      ready("owner"),
      "en",
      "/settings/modules",
      table,
    );
    expect(html).toMatch(/<h2[^>]*>No modules are installed<\/h2>/);
    expect(html).not.toContain('role="list"');
    const arabic = await renderSession(
      ready("owner"),
      "ar",
      "/settings/modules",
      table,
    );
    expect(arabic).toMatch(/<h1[^>]*>الوحدات<\/h1>/);
    expect(arabic).toMatch(/<h2[^>]*>لا توجد وحدات مثبّتة<\/h2>/);
  });

  it("says why when the list could not be read, and offers to try again", async () => {
    const html = await renderSession(
      ready("owner"),
      "en",
      "/settings/modules",
      {
        [MODULES]: [503, refused("error.service.unavailable")],
      },
    );
    expect(html).toMatch(/<h1[^>]*>Modules<\/h1>/);
    expect(html).toMatch(/role="alert"[^>]*>The service is not available/);
    expect(html).toMatch(/<button[^>]*>Try again<\/button>/);
  });

  it("is not there for a member: no entry in the rail, and no page", async () => {
    const html = await renderSession(
      ready("member"),
      "en",
      "/settings/modules",
      {
        [MODULES]: [200, { modules: states }],
      },
    );
    expect(html).toMatch(/<h1[^>]*>Page not found<\/h1>/);
    expect(html).not.toContain('href="/settings/modules"');
    const home = await renderSession(ready("member"));
    expect(home).not.toContain("/settings");
  });
});

const MEMBERS = "GET /api/organizations/current/members";
const INVITATIONS = "GET /api/organizations/current/invitations";
const NONE_PENDING: Answer = [200, { emailing: true, invitations: [] }];
const person = (
  n: number,
  name: string,
  role: Member["role"],
  joinedAt = "2026-11-02T09:30:00.000Z",
  primaryOwner = false,
): Member => ({
  userId: `0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0c${String(n).padStart(2, "0")}`,
  name,
  email: `${name.split(" ")[0]?.toLowerCase()}@example.com`,
  role,
  primaryOwner,
  joinedAt,
});
// The signed-in person is the first of these: the ids are the same.
const zainab = (role: Member["role"]) => person(1, "Zainab M.", role);
const omar = person(21, "Omar K.", "owner");
const hana = person(22, "Hana S.", "admin");
// At midday UTC: the same day in nearly every time zone the tests run in.
const yusuf = person(23, "Yusuf A.", "member", "2026-12-09T12:00:00.000Z");
const viewer = (role: Member["role"]) => ({ userId: user.id, role });
const pending = (
  n: number,
  role: Member["role"],
  delivery: InvitationDelivery,
): PendingInvitation => ({
  id: `0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0d${String(n).padStart(2, "0")}`,
  email: `invited${n}@example.com`,
  role,
  createdAt: "2026-12-14T12:00:00.000Z",
  expiresAt: "2026-12-21T12:00:00.000Z",
  delivery,
});

describe("the members page", () => {
  it("offers the roles the server would accept, and no others", () => {
    const all = [zainab("owner"), omar, hana, yusuf];
    // An owner may give anyone any role.
    expect(rolesToGive(viewer("owner"), yusuf, all)).toEqual([
      "admin",
      "owner",
    ]);
    expect(rolesToGive(viewer("owner"), hana, all)).toEqual([
      "member",
      "owner",
    ]);
    expect(rolesToGive(viewer("owner"), omar, all)).toEqual([
      "member",
      "admin",
    ]);
    expect(rolesToGive(viewer("owner"), zainab("owner"), all)).toEqual([
      "member",
      "admin",
    ]);

    // An admin makes a member an admin and may step down: nothing else.
    const asAdmin = [zainab("admin"), omar, hana, yusuf];
    expect(rolesToGive(viewer("admin"), yusuf, asAdmin)).toEqual(["admin"]);
    expect(rolesToGive(viewer("admin"), hana, asAdmin)).toEqual([]);
    expect(rolesToGive(viewer("admin"), omar, asAdmin)).toEqual([]);
    expect(rolesToGive(viewer("admin"), zainab("admin"), asAdmin)).toEqual([
      "member",
    ]);

    // What only an owner can take back is asked about first.
    expect(reversible(viewer("admin"), yusuf, "admin", asAdmin)).toBe(false);
    expect(reversible(viewer("owner"), yusuf, "admin", asAdmin)).toBe(true);
    expect(reversible(viewer("owner"), hana, "owner", asAdmin)).toBe(true);

    // The only owner keeps the role, whoever asks.
    const oneOwner = [zainab("owner"), hana, yusuf];
    expect(rolesToGive(viewer("owner"), zainab("owner"), oneOwner)).toEqual([]);
    expect(mayRemove(viewer("owner"), zainab("owner"), oneOwner)).toBe(false);
  });

  it("offers removal where the server would accept it", () => {
    const all = [zainab("owner"), omar, hana, yusuf];
    for (const member of all) {
      expect(mayRemove(viewer("owner"), member, all)).toBe(true);
    }
    // An admin removes members only, and may leave.
    const asAdmin = [zainab("admin"), omar, hana, yusuf];
    expect(mayRemove(viewer("admin"), yusuf, asAdmin)).toBe(true);
    expect(mayRemove(viewer("admin"), hana, asAdmin)).toBe(false);
    expect(mayRemove(viewer("admin"), omar, asAdmin)).toBe(false);
    expect(mayRemove(viewer("admin"), zainab("admin"), asAdmin)).toBe(true);
    // The only owner cannot be removed, by an admin or by themselves.
    expect(mayRemove(viewer("admin"), omar, [zainab("admin"), omar])).toBe(
      false,
    );
  });

  it("keeps the primary owner, who alone may pass that on, to an owner", () => {
    const first = { ...zainab("owner"), primaryOwner: true };
    const all = [first, omar, hana, yusuf];
    const other = { userId: omar.userId, role: "owner" as const };
    for (const who of [viewer("owner"), other]) {
      expect(rolesToGive(who, first, all)).toEqual([]);
      expect(mayRemove(who, first, all)).toBe(false);
    }
    expect(mayRemove(other, omar, all)).toBe(true);
    const passable = (who: Parameters<typeof mayPassPrimaryOwner>[0]) =>
      all.filter((one) => mayPassPrimaryOwner(who, one, all));
    expect(passable(viewer("owner"))).toEqual([omar]);
    expect(passable(other)).toEqual([]);
  });

  it("passes the primary ownership on through the declared route", async () => {
    const { api, calls } = server({
      "PUT /api/organizations/current/primary-owner": [
        200,
        { userId: omar.userId },
      ],
    });
    await passPrimaryOwner(api, omar.userId);
    expect(calls[0]?.body).toEqual({ userId: omar.userId });
  });

  it("marks the primary owner, and offers them to pass that on", async () => {
    const first = { ...zainab("owner"), primaryOwner: true };
    const html = await renderSession(
      ready("owner"),
      "en",
      "/settings/members",
      {
        [MEMBERS]: [200, { members: [omar, hana, first] }],
        [INVITATIONS]: NONE_PENDING,
      },
    );
    const table = html.slice(html.indexOf("<table"), html.indexOf("</table>"));
    const [owner = "", admin = "", own = ""] = table.split("<tr").slice(2);
    expect(own).toContain(">Primary owner<");
    expect(owner).not.toContain(">Primary owner<");
    expect(owner).toContain('aria-label="Make Omar K. the primary owner"');
    for (const row of [admin, own]) {
      expect(row).not.toContain("Make primary owner");
    }
    // Their own place is not offered to leave.
    expect(own).not.toContain("Leave");
    // An admin sees the mark, and no action.
    const seen = await renderSession(
      ready("admin"),
      "ar",
      "/settings/members",
      {
        [MEMBERS]: [
          200,
          { members: [{ ...omar, primaryOwner: true }, zainab("admin")] },
        ],
        [INVITATIONS]: NONE_PENDING,
      },
    );
    expect(seen).toContain("المالك الأساسي");
    expect(seen).not.toContain("جعله المالك الأساسي");
  });

  it("invites with no role above one's own", () => {
    expect(rolesToInvite("owner")).toEqual(["member", "admin", "owner"]);
    expect(rolesToInvite("admin")).toEqual(["member", "admin"]);
    expect(rolesToInvite("member")).toEqual([]);
  });

  it("lists, changes, removes and invites through the declared routes", async () => {
    const members = [zainab("admin"), yusuf];
    const one = `/api/organizations/current/members/${yusuf.userId}`;
    const { api, calls } = server({
      [MEMBERS]: [200, { members }],
      [`PATCH ${one}`]: [200, { userId: yusuf.userId, role: "admin" }],
      [`DELETE ${one}`]: [204],
      "POST /api/organizations/current/invitations": [
        [201, { id: yusuf.userId, link: "/invite#org=a&token=b" }],
        [201, { id: yusuf.userId, emailed: true }],
      ],
    });
    expect(await listMembers(api)).toEqual(members);
    await changeMemberRole(api, yusuf.userId, "admin");
    expect(calls[1]?.body).toEqual({ role: "admin" });
    await removeMember(api, yusuf.userId);
    expect(calls[2]?.route).toBe(`DELETE ${one}`);

    // The answer carries the link to copy; an emailed one has none.
    const input = { email: "  new@example.com ", role: "member" as const };
    expect(await inviteMember(api, input)).toEqual({
      id: yusuf.userId,
      link: "/invite#org=a&token=b",
    });
    expect(calls[3]?.body).toEqual({
      email: "new@example.com",
      role: "member",
    });
    expect(await inviteMember(api, input)).toEqual({
      id: yusuf.userId,
      emailed: true,
    });
  });

  it("keeps the server's answer when a change is refused", async () => {
    const one = `/api/organizations/current/members/${omar.userId}`;
    const { api } = server({
      [`PATCH ${one}`]: [409, refused("error.organization.last_owner")],
      [`DELETE ${one}`]: [404, refused("error.organization.member_not_found")],
    });
    await expect(
      changeMemberRole(api, omar.userId, "member"),
    ).rejects.toMatchObject({ code: "error.organization.last_owner" });
    await expect(removeMember(api, omar.userId)).rejects.toMatchObject({
      code: "error.organization.member_not_found",
    });
  });

  it("shows each member with what an admin may do about them", async () => {
    const members = [hana, omar, yusuf, zainab("admin")];
    const html = await renderSession(
      ready("admin"),
      "en",
      "/settings/members",
      {
        [MEMBERS]: [200, { members }],
        [INVITATIONS]: NONE_PENDING,
      },
    );
    expect(html).toMatch(/<h1[^>]*>Members<\/h1>/);
    const rows = html.split("<tr").slice(2);
    expect(rows).toHaveLength(4);
    const [other = "", owner = "", member = "", own = ""] = rows;

    // Another admin and an owner: shown, with nothing to do about them.
    expect(other).toContain("Hana S.");
    expect(other).toContain("hana@example.com");
    expect(other).toContain("Admin");
    expect(other).not.toContain("<button");
    expect(owner).toContain("Owner");
    expect(owner).not.toContain("<button");

    // A member: the role is a menu, and they can be removed.
    expect(member).toContain(
      'aria-label="Change the role of Yusuf A., now Member"',
    );
    expect(member).toContain('aria-label="Remove Yusuf A."');
    expect(member).toContain("December 9, 2026");

    // The admin's own row is marked; they may step down, and leave.
    expect(own).toContain(">You<");
    expect(own).toContain(
      'aria-label="Change the role of Zainab M., now Admin"',
    );
    expect(own).toMatch(/<button[^>]*aria-label="Leave"[^>]*>Leave<\/button>/);
    for (const row of [other, owner, member]) {
      expect(row).not.toContain(">You<");
    }

    expect(html).toMatch(/<button[^>]*>.*Invite<\/button>/);
    // The rail leads to the settings, and the settings lead here.
    const rail = tagWith(html, 'aria-label="Settings"');
    expect(rail).toContain('href="/settings/members"');
    expect(rail).toContain('aria-current="page"');
    const nav = sheet(html);
    expect(tagWith(nav, 'href="/settings/members"')).toContain(
      'aria-current="page"',
    );
    expect(tagWith(nav, 'href="/settings/modules"')).not.toContain(
      "aria-current",
    );
  });

  it("offers what the viewer's own row allows, not the session's role", async () => {
    // The session still says admin; the list says they are a member now.
    const html = await renderSession(
      ready("admin"),
      "en",
      "/settings/members",
      {
        [MEMBERS]: [200, { members: [hana, yusuf, zainab("member")] }],
        [INVITATIONS]: NONE_PENDING,
      },
    );
    expect(html).not.toContain("Change the role of Yusuf A.");
    expect(html).not.toContain('aria-label="Remove Yusuf A."');
    expect(html).not.toMatch(/<button[^>]*>.*Invite<\/button>/);
    expect(html).toMatch(/<button[^>]*aria-label="Leave"/);
  });

  it("leaves the only owner their role and their place", async () => {
    const members = [hana, yusuf, zainab("owner")];
    const html = await renderSession(
      ready("owner"),
      "en",
      "/settings/members",
      {
        [MEMBERS]: [200, { members }],
        [INVITATIONS]: NONE_PENDING,
      },
    );
    const [admin = "", member = "", own = ""] = html.split("<tr").slice(2);
    expect(admin).toContain("Change the role of Hana S.");
    expect(admin).toContain('aria-label="Remove Hana S."');
    expect(member).toContain("Change the role of Yusuf A.");
    expect(own).toContain(">You<");
    expect(own).not.toContain("<button");
    expect(html).not.toContain("You are the only member.");
  });

  it("is in Arabic too, with Latin digits, and says when one is alone", async () => {
    const html = await renderSession(
      ready("owner"),
      "ar",
      "/settings/members",
      {
        [MEMBERS]: [200, { members: [zainab("owner")] }],
        [INVITATIONS]: NONE_PENDING,
      },
    );
    expect(html).toMatch(/<h1[^>]*>الأعضاء<\/h1>/);
    expect(html).toContain(">أنت<");
    expect(html).toContain("مالك");
    expect(html).toContain("2026");
    expect(html).not.toMatch(OTHER_DIGITS);
    expect(html).toContain("أنت العضو الوحيد. ادعُ من تعمل معهم.");
  });

  it("gives the link to pass on where no email is sent", async () => {
    const rendered = async (
      locale: Locale,
      made: MadeInvitation,
      options: { emailing?: boolean; delivery?: InvitationDelivery } = {},
    ) =>
      renderToString(
        <I18nextProvider i18n={await createI18n(locale, [notes])}>
          {/* Its words are a dialog's title and description. */}
          <Dialog open>
            <InvitationMade
              invitation={made}
              delivery={options.delivery ?? "queued"}
              emailing={options.emailing ?? false}
              origin="https://media.example"
              copy={() => Promise.resolve()}
              onRenew={() => Promise.resolve()}
            />
          </Dialog>
        </I18nextProvider>,
      );
    // The address is isolated from the sentence around it; read without that.
    const said = async (...args: Parameters<typeof rendered>) =>
      (await rendered(...args)).replace(/[\u2068\u2069]/g, "");
    const id = yusuf.userId;
    const email = "new@example.com";
    const path = `/invite#org=${north.orgId}&token=one-time-secret`;
    expect(fullLink(path, "https://media.example")).toBe(
      `https://media.example${path}`,
    );

    // The whole address, in a field that can be copied from.
    const linked = await said("en", { id, email, link: path });
    expect(linked).toContain("Send this link to new@example.com");
    expect(await rendered("ar", { id, email, link: path })).toContain(
      "\u2068new@example.com\u2069",
    );
    const field = tagWith(linked, 'aria-label="Invitation link"');
    expect(field).toContain("readOnly");
    expect(field).toContain(
      `value="https://media.example${path.replace("&", "&amp;")}"`,
    );
    expect(linked).toMatch(/<button[^>]*>.*Copy link<\/button>/);
    expect(linked).toContain("sends no email");
    expect(linked).toContain("works once, and expires after 7 days.");
    const arabic = await said("ar", { id, email, link: path });
    expect(arabic).toContain("وتنتهي صلاحيته بعد 7 أيام.");
    expect(arabic).not.toMatch(OTHER_DIGITS);

    // Copied instead of emailed: it says the earlier invitation is gone.
    const replaced = await said(
      "en",
      { id, email, link: path, replaced: true },
      { emailing: true },
    );
    expect(replaced).toContain("replaces the earlier invitation");
    expect(replaced).not.toContain("sends no email");
    const replacedArabic = await said(
      "ar",
      { id, email, link: path, replaced: true },
      { emailing: true },
    );
    expect(replacedArabic).toContain("يحلّ هذا الرابط محلّ الدعوة السابقة");

    // Emailed: on its way, where it stands, and the link to copy as well.
    const mailed = await said(
      "en",
      { id, email, link: path, emailed: true },
      { emailing: true },
    );
    expect(mailed).toContain("Invitation sent");
    expect(mailed).toContain("on its way to new@example.com.");
    expect(mailed).toContain("You can also copy the link");
    expect(mailed).toContain("expires after 7 days.");
    expect(mailed).not.toContain("sends no email");
    expect(mailed).toContain("Email queued");
    expect(tagWith(mailed, 'aria-label="Invitation link"')).toContain(
      `value="https://media.example${path.replace("&", "&amp;")}"`,
    );
    expect(mailed).toMatch(/<button[^>]*>.*Copy link<\/button>/);
    expect(mailed).toMatch(/<button[^>]*>.*Resend<\/button>/);
    expect(mailed).not.toContain("Copy link instead");
    const failed = await said(
      "en",
      { id, email, link: path, emailed: true },
      { emailing: true, delivery: "failed" },
    );
    expect(failed).toContain("Email not delivered");
    expect(failed).toContain("could not be delivered");
    const mailedArabic = await said(
      "ar",
      { id, email, link: path, emailed: true },
      { emailing: true, delivery: "sent" },
    );
    expect(mailedArabic).toContain("أُرسلت الدعوة");
    expect(mailedArabic).toContain("أُرسلت الرسالة");
    expect(mailedArabic).toContain("بعد 7 أيام.");
    expect(mailedArabic).not.toMatch(OTHER_DIGITS);

    // An answer without a link offers a new one in its place.
    const unlinked = await said("en", { id, email, emailed: true });
    expect(unlinked).not.toContain("<input");
    expect(unlinked).toMatch(/<button[^>]*>.*Copy link instead<\/button>/);
  });

  it("says the email is not set up in the form, only when it is not", async () => {
    const form = async (locale: Locale, emailing: boolean) =>
      renderToString(
        <I18nextProvider i18n={await createI18n(locale, [notes])}>
          <Dialog open>
            <InvitationForm
              roles={["member", "admin"]}
              emailing={emailing}
              onInvite={() => Promise.resolve({ id: yusuf.userId })}
              onMade={() => undefined}
            />
          </Dialog>
        </I18nextProvider>,
      );
    const without = await form("en", false);
    // The note, and nothing else about why: no status, no setting.
    expect(without.match(/<p role="note"[^>]*>([^<]*)<\/p>/)?.[1]).toBe(
      "Email is not set up for this install, so no email is sent: you get a link to pass on yourself.",
    );
    expect(await form("ar", false)).toContain(
      "البريد الإلكتروني غير مُعَدّ في هذه النسخة",
    );
    const mailing = await form("en", true);
    expect(mailing).not.toContain('role="note"');
    expect(mailing).not.toContain("Email is not set up");
  });

  it("reads the invitations and renews them through the declared routes", async () => {
    const one = pending(1, "member", "failed");
    const renew = `POST /api/organizations/current/invitations/${one.id}/renew`;
    const { api, calls } = server({
      [INVITATIONS]: [200, { emailing: true, invitations: [one] }],
      [renew]: [
        [201, { id: yusuf.userId, emailed: true }],
        [
          201,
          { id: hana.userId, link: "/invite#org=a&token=c", emailed: false },
        ],
      ],
    });
    expect(await listInvitations(api)).toEqual({
      emailing: true,
      invitations: [one],
    });
    expect(await renewInvitation(api, one.id, "email")).toEqual({
      id: yusuf.userId,
      emailed: true,
    });
    expect(calls[1]?.body).toEqual({ by: "email" });
    expect(await renewInvitation(api, one.id, "link")).toEqual({
      id: hana.userId,
      link: "/invite#org=a&token=c",
    });
    expect(calls[2]?.body).toEqual({ by: "link" });
  });

  it("revokes an invitation through the declared route", async () => {
    const one = pending(1, "member", "sent");
    const { api, calls } = server({
      [`DELETE /api/organizations/current/invitations/${one.id}`]: [204, null],
    });
    await revokeInvitation(api, one.id);
    expect(calls).toHaveLength(1);
  });

  it("explains that an email went out a moment ago", async () => {
    const refusal = new ApiError(429, "error.invitation.sent_recently");
    const said = async (locale: Locale) =>
      errorMessage((await createI18n(locale, [notes])).t, refusal);
    expect(await said("en")).toContain("a moment ago");
    expect(await said("ar")).toContain("قبل لحظات");
  });

  it("follows where an email stands, and reads less often as it waits", () => {
    const list = [pending(1, "member", "sent"), pending(2, "admin", "failed")];
    expect(deliveryOf(list, list[1]?.id ?? "")).toBe("failed");
    // Just made, not listed yet: on its way.
    expect(deliveryOf(list, yusuf.userId)).toBe("queued");
    expect(emailsUnderWay(list)).toBe(false);
    expect(emailsUnderWay([...list, pending(3, "member", "queued")])).toBe(
      true,
    );
    expect(emailsUnderWay([pending(4, "member", "none")])).toBe(false);
    expect(nextRead(0)).toBe(5_000);
    expect(nextRead(1)).toBe(7_500);
    expect(nextRead(20)).toBe(60_000);
  });

  it("lists pending invitations with where each email stands", async () => {
    const invitations = [
      pending(1, "member", "queued"),
      pending(2, "admin", "sent"),
      pending(3, "member", "failed"),
      pending(4, "owner", "none"),
    ];
    const page = (locale: Locale, emailing: boolean) =>
      renderSession(ready("admin"), locale, "/settings/members", {
        [MEMBERS]: [200, { members: [zainab("admin"), yusuf] }],
        [INVITATIONS]: [200, { emailing, invitations }],
      });
    const html = await page("en", true);
    expect(html).toMatch(/<h2[^>]*>Pending invitations<\/h2>/);
    const tables = html.split("<table");
    const rows = (tables[2] ?? "").split("<tr").slice(2);
    expect(rows).toHaveLength(4);
    const [queued = "", sent = "", failed = "", owner = ""] = rows;
    expect(queued).toContain("invited1@example.com");
    expect(queued).toContain("Email queued");
    expect(sent).toContain("Admin");
    expect(sent).toContain("Email sent");
    expect(failed).toContain("Email not delivered");
    expect(failed).toContain("text-destructive");
    expect(owner).toContain("Link only");
    // Resend and Copy link, where the admin may invite with that role.
    expect(failed).toContain(
      'aria-label="Resend the invitation to invited3@example.com"',
    );
    expect(failed).toContain(
      'aria-label="Copy a new link for invited3@example.com"',
    );
    expect(failed).toContain(
      'aria-label="Revoke the invitation to invited3@example.com"',
    );
    expect(owner).not.toContain("<button");
    // No link and no token anywhere on the page.
    expect(html).not.toContain("/invite#");
    expect(html).not.toContain("token");

    // Without email there is no Resend; Copy link stays.
    const plain = await page("en", false);
    expect(plain).not.toContain("Resend");
    expect(plain).toContain("Copy a new link for invited3@example.com");

    const arabic = await page("ar", true);
    expect(arabic).toContain("دعوات قيد الانتظار");
    expect(arabic).toContain("لم تُسلَّم الرسالة");
    expect(arabic).toContain("إعادة الإرسال");
    expect(arabic).not.toMatch(OTHER_DIGITS);
  });

  it("says why when the list could not be read, and offers to try again", async () => {
    const html = await renderSession(
      ready("admin"),
      "en",
      "/settings/members",
      {
        [MEMBERS]: [503, refused("error.service.unavailable")],
        [INVITATIONS]: NONE_PENDING,
      },
    );
    expect(html).toMatch(/<h1[^>]*>Members<\/h1>/);
    expect(html).toMatch(/role="alert"[^>]*>The service is not available/);
    expect(html).toMatch(/<button[^>]*>Try again<\/button>/);
  });

  it("is not there for a member", async () => {
    const html = await renderSession(
      ready("member"),
      "en",
      "/settings/members",
      {
        [MEMBERS]: [200, { members: [zainab("member")] }],
        [INVITATIONS]: NONE_PENDING,
      },
    );
    expect(html).toMatch(/<h1[^>]*>Page not found<\/h1>/);
    expect(html).not.toContain("<table");
  });
});

describe("codes become sentences", () => {
  it("has a sentence for each explained error, in both languages", async () => {
    for (const locale of LOCALES) {
      const { t } = await createI18n(locale, []);
      const general = t(GENERAL_ERROR);
      expect(general).not.toBe(GENERAL_ERROR);
      for (const code of EXPLAINED_ERRORS) {
        const sentence = errorMessage(t, new ApiError(400, code));
        expect(sentence).not.toBe(`app.${code}`);
        expect(sentence).not.toBe(general);
      }
      // Anything else, coded or not, gets the general sentence.
      expect(errorMessage(t, new ApiError(500, "error.other"))).toBe(general);
      expect(errorMessage(t, new Error("boom"))).toBe(general);
    }
  });

  it("says how long to wait, in the language's plural and in Latin digits", async () => {
    const limited = (retryAfter: number) =>
      new ApiError(429, "error.auth.rate_limited", { retryAfter });
    const english = await createI18n("en", []);
    expect(errorMessage(english.t, limited(1))).toContain("in 1 second.");
    expect(errorMessage(english.t, limited(37))).toContain("in 37 seconds.");
    const arabic = await createI18n("ar", []);
    expect(errorMessage(arabic.t, limited(2))).toContain("ثانيتين");
    expect(errorMessage(arabic.t, limited(5))).toContain("5 ثوانٍ");
    const many = errorMessage(arabic.t, limited(37));
    expect(many).toContain("37 ثانية");
    expect(many).not.toMatch(OTHER_DIGITS);
  });

  it("checks a form against the request's schema", async () => {
    const schema = sessionRoutes.signIn.schema.body;
    expect(
      checkForm(schema, { email: "ana@example.com", password: "x" }),
    ).toBeUndefined();
    // A field left empty is missing, whatever rule it broke first.
    expect(checkForm(schema, { email: "", password: "" })).toEqual({
      fields: {
        email: { in: "body", field: "email", code: "missing", format: "email" },
        password: {
          in: "body",
          field: "password",
          code: "missing",
          minimum: 1,
        },
      },
    });
    const { fields } = checkForm(schema, {
      email: "ana@",
      password: "x".repeat(129),
    }) ?? { fields: {} };
    const { t } = await createI18n("en", []);
    expect(fields["email"] && issueMessage(t, fields["email"])).toBe(
      "Enter a valid email address.",
    );
    expect(fields["password"] && issueMessage(t, fields["password"])).toBe(
      "Use at most 128 characters.",
    );
    expect(issueMessage(t, { in: "body", field: "x", code: "missing" })).toBe(
      "This field is required.",
    );
    // A name of spaces only is as good as none.
    const spaces = checkForm(accountRoutes.setup.schema.body, {
      token: "t",
      name: "   ",
      email: "zainab@example.com",
      password: "long enough",
      organization: { name: "North Studio", slug: "north-studio" },
    });
    expect(spaces?.fields["name"]?.code).toBe("missing");
    // A field states its own rule where it has one.
    const setup = checkForm(accountRoutes.setup.schema.body, {
      token: "t",
      name: "Zainab M.",
      email: "zainab@example.com",
      password: "short",
      organization: { name: "North Studio", slug: "North Studio" },
    });
    const slug = setup?.fields["organization.slug"];
    expect(
      slug && issueMessage(t, slug, { invalid_format: "app.setup.slug.rule" }),
    ).toBe("Use lower-case letters, digits and single hyphens.");
    const password = setup?.fields["password"];
    expect(password && issueMessage(t, password)).toBe(
      "Use at least 8 characters.",
    );
  });

  it("has every message in both languages", async () => {
    // Plural forms differ per language; the message before the suffix is
    // what both must have.
    const plural = /_(zero|one|two|few|many|other)$/;
    const names = async (locale: Locale) => {
      const loaded = (await import(`./messages/${locale}.json`)) as {
        default: Record<string, string>;
      };
      return [
        ...new Set(
          Object.keys(loaded.default).map((key) => key.replace(plural, "")),
        ),
      ].sort();
    };
    expect(await names("ar")).toEqual(await names("en"));
  });
});
