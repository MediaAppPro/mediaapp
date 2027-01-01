import {
  Button,
  DirectionProvider,
  TooltipProvider,
  type WebModule,
  useLocale,
} from "@mediaapp/ui";
import { type RouterHistory, RouterProvider } from "@tanstack/react-router";
import type { i18n } from "i18next";
import { type ReactNode, useEffect, useState } from "react";
import { I18nextProvider, useTranslation } from "react-i18next";
import { type Api, ApiError } from "./api.ts";
import type { ErrorIds, ErrorSink } from "./error-forwarder.ts";
import { errorMessage, notDownloaded } from "./explain.ts";
import { loadModuleMessages } from "./i18n.ts";
import { directionOf } from "./locale.ts";
import {
  linkedOrganizationOf,
  withoutOrganization,
} from "./organization-link.ts";
import { EntryPage } from "./pages/entry.tsx";
import { InvitationPage, InvitationReopen } from "./pages/invitation.tsx";
import {
  NotYourOrganization,
  SwitchOrganization,
} from "./pages/linked-organization.tsx";
import { Organizations } from "./pages/organizations.tsx";
import { applyProfile } from "./profile.ts";
import { ProfileSaver, createSaveProfile } from "./profile-saver.ts";
import { Setup } from "./pages/setup.tsx";
import { SignIn } from "./pages/sign-in.tsx";
import { type AppRouter, createAppRouter } from "./router.tsx";
import {
  type SessionState,
  acceptInvitation,
  afterRefusal,
  atLinkedOrganization,
  chooseOrganization,
  loadInvitation,
  refusalToShow,
  rereadSession,
  setUp,
  signIn,
  signInToAccept,
  settleWorkspace,
  signOut,
} from "./session.ts";
import type { Updates } from "./updates.ts";
import type { WorkspaceChoice } from "./workspace-choice.ts";
import { SessionRefresh } from "./refresh.ts";

/**
 * Direction follows the language being shown, on the page (`lang`, `dir`)
 * and in the components. Changing the language needs nothing else.
 */
function Direction({ children }: { children: ReactNode }) {
  const locale = useLocale();
  useEffect(() => {
    document.documentElement.lang = locale;
    document.documentElement.dir = directionOf(locale);
  }, [locale]);
  return (
    <DirectionProvider direction={directionOf(locale)}>
      {children}
    </DirectionProvider>
  );
}

/** What every page needs around it: messages, direction and tooltips. */
function Providers(props: { i18n: i18n; children: ReactNode }) {
  return (
    <I18nextProvider i18n={props.i18n}>
      <Direction>
        <TooltipProvider>{props.children}</TooltipProvider>
      </Direction>
    </I18nextProvider>
  );
}

/** The app for one user and organization: the providers and the routes. */
export function App(props: { i18n: i18n; router: AppRouter }) {
  return (
    <Providers i18n={props.i18n}>
      <RouterProvider router={props.router} />
    </Providers>
  );
}

/**
 * Shown when the app could not find out who is signed in, or could not open.
 * When the server's answer, or its silence, is known, it says that, and when
 * a part of the app did not arrive it names the connection; otherwise it
 * does not guess at the reason.
 */
function LoadFailed(props: { error?: unknown; onRetry: () => void }) {
  const { t } = useTranslation();
  const description =
    props.error instanceof ApiError
      ? t("app.load_failed.reason", { reason: errorMessage(t, props.error) })
      : t(
          notDownloaded(props.error)
            ? "app.load_failed.download"
            : "app.load_failed",
        );
  return (
    <EntryPage title={t("app.name")} description={description}>
      <Button variant="secondary" onClick={props.onRetry}>
        {t("app.retry")}
      </Button>
    </EntryPage>
  );
}

/** What the app is given to run with. */
export interface SessionOptions {
  i18n: i18n;
  modules: readonly WebModule[];
  api: Api;
  /** Leaves the app after signing out. A full page load by default. */
  leave?: () => void;
  /**
   * Moves the address to the app's first page without loading anything,
   * once an invitation is accepted: the link is left behind.
   */
  arrive?: () => void;
  history?: RouterHistory;
  /**
   * The workspace the app works in, which the API names in its requests.
   * Without one, as in tests, the bootstrap's own workspace is used.
   */
  workspace?: WorkspaceChoice;
  /**
   * Error reporting (#140): told who is signed in at each step, and why a
   * step could not load. Without it, as in tests, nothing is reported.
   */
  errors?: Pick<ErrorSink, "identify" | "report">;
  /** Told the server's build whenever an answer carries it (#49). */
  updates?: Updates;
}

/** Who is signed in at a step, for the tags of error reports. */
export function errorIdsOf(state: SessionState | "failed"): ErrorIds {
  if (state === "failed") return {};
  switch (state.status) {
    case "ready":
      return { userId: state.user.id, orgId: state.bootstrap.orgId };
    case "organizations":
    case "link-switch":
    case "link-not-member":
      return { userId: state.user.id };
    case "invitation":
      return state.user ? { userId: state.user.id } : {};
    default:
      return {};
  }
}

/** A step of the session, with the app's router once the session is ready. */
export interface Opened {
  /** Where the person stands, from `loadSession`; `failed` when unknown. */
  state: SessionState | "failed";
  router: AppRouter | null;
  /** Why the app could not load, where that is known. */
  error?: unknown;
}

/** A fresh page load of the app's first page. */
function leaveToStart() {
  // A browser may keep the page it leaves and show it again on Back. What
  // it keeps of this one is blank.
  document.body.hidden = true;
  window.location.assign("/");
}

/** The app's first page as the address, in place of an invitation link. */
function arriveAtStart(history?: RouterHistory) {
  // Through the app's history where it has one: the routers read the
  // address from it, and would not see the browser's own changed.
  if (history) history.replace("/");
  else window.history.replaceState(null, "", "/");
}

/** The part of `window` that `reloadWhenRestored` uses. */
export interface RestorablePage {
  addEventListener(
    type: "pageshow",
    listener: (event: { persisted: boolean }) => void,
  ): void;
  location: { reload(): void };
}

/**
 * Loads the page again when the browser brings it back as it was left
 * (Back or Forward), which it does without asking the server anything. The
 * session may have ended since: after signing out, Back would otherwise
 * show the last person's screen.
 */
export function reloadWhenRestored(page: RestorablePage = window): void {
  page.addEventListener("pageshow", (event) => {
    if (event.persisted) page.location.reload();
  });
}

/**
 * Gets a step ready to show. Once someone is signed in, their profile's
 * language and colour scheme come first. For a ready session the step is
 * the app itself: the enabled modules' messages, the router for this user
 * and organization, and the page that was asked for, loaded before
 * anything is drawn. Every step comes through here, so this is where a link
 * that names an organization is held to it, before the app opens in another.
 */
export async function open(
  options: SessionOptions,
  asked: SessionState | "failed",
  /** Why it failed, for a `failed` state whose reason is known. */
  error?: unknown,
): Promise<Opened> {
  if (asked === "failed") {
    // The error report drops expected refusals; see `error-reporting.ts`.
    if (error !== undefined) options.errors?.report(error);
    return { state: asked, router: null, error };
  }
  const { i18n, modules, api, history, workspace, updates } = options;
  const linked = history ? linkedOrganizationOf(history.location) : null;
  const state =
    linked === null ? asked : await atLinkedOrganization(api, asked, linked);
  options.errors?.identify(errorIdsOf(state));
  if (
    state.status === "ready" ||
    state.status === "organizations" ||
    state.status === "link-switch" ||
    state.status === "link-not-member"
  ) {
    await applyProfile(i18n, state.user);
  }
  if (state.status !== "ready") return { state, router: null };
  if (history && linked !== null) {
    history.replace(withoutOrganization(history.location));
  }
  const ready = workspace
    ? await settleWorkspace(
        api,
        state,
        workspace,
        (history ?? window).location.pathname,
      )
    : state;
  const { user, bootstrap } = ready;
  updates?.saw(bootstrap.build);
  const leave = options.leave ?? leaveToStart;
  const installed = new Set(modules.map((module) => module.id));
  await loadModuleMessages(
    i18n,
    bootstrap.modules.filter((id) => installed.has(id)),
  );
  const router = createAppRouter({
    modules,
    bootstrap,
    user,
    // Nothing of the session stays in memory: the app is loaded again.
    signOut: async () => {
      await signOut(api);
      leave();
    },
    api,
    loadModuleNames: () =>
      loadModuleMessages(
        i18n,
        modules.map((module) => module.id),
      ),
    ...(workspace
      ? { switchWorkspace: (id: string) => workspace.choose(user.id, id) }
      : {}),
    ...(history ? { history } : {}),
    ...(updates ? { updates } : {}),
  });
  await router.load();
  return { state: ready, router };
}

/**
 * The whole web app. It shows the step the session is at: first-run setup,
 * the sign-in page, the organization choice, an invitation, or the app
 * itself. The sign-in page appears at whatever address was opened, so after
 * signing in the person is on the page they asked for.
 */
export function Session(props: SessionOptions & { initial: Opened }) {
  const { api } = props;
  const [{ state, router, error: failure }, setOpened] = useState(
    props.initial,
  );

  // A step that is refused rejects, and its page says why. Once the step
  // has gone through, what fails is the app's own loading: that is the
  // load-failed page, not a reason to send the step again.
  const settle = async (next: Promise<SessionState | "failed">) => {
    const state = await next;
    setOpened(
      await open(props, state).catch((reason: unknown) =>
        open(props, "failed", reason),
      ),
    );
  };
  // A workspace chosen in the app: the session is read again for it, and
  // the app is built anew from what it says (#105, section 3). Only while
  // the app is open: on a step before it, the tab may still name the
  // workspace of whoever used it last, and its refusal goes to the step,
  // which reads again without one and finishes itself (#149).
  const { workspace } = props;
  const appOpen = router !== null;
  useEffect(
    () =>
      appOpen
        ? workspace?.subscribe(() => {
            void settle(rereadSession(api));
          })
        : undefined,
    // `settle` only reads the props it was built with.
    [workspace, api, appOpen],
  );
  const leave = async () => {
    await signOut(api);
    (props.leave ?? leaveToStart)();
  };
  // Signed in before the app opens (choosing an organization, or at an
  // invitation): a language chosen there is saved to the profile, and the
  // step's user carries it, so opening the app does not undo it.
  const [saveProfile] = useState(() =>
    createSaveProfile(api, (saved) =>
      setOpened((opened) => {
        const { state } = opened;
        if (state === "failed" || !("user" in state) || !state.user) {
          return opened;
        }
        return {
          ...opened,
          state: { ...state, user: { ...state.user, ...saved } },
        };
      }),
    ),
  );
  const signedIn =
    state !== "failed" &&
    (state.status === "organizations" ||
      state.status === "link-switch" ||
      state.status === "link-not-member" ||
      (state.status === "invitation" && state.user !== null));

  let page: ReactNode;
  if (state === "failed") {
    page = (
      <LoadFailed error={failure} onRetry={() => window.location.reload()} />
    );
  } else if (state.status === "setup") {
    page = (
      <Setup
        onSetUp={(input) => settle(setUp(api, input))}
        onSignIn={() =>
          setOpened({ state: { status: "signed-out" }, router: null })
        }
      />
    );
  } else if (state.status === "signed-out") {
    page = (
      <SignIn
        reason={state.reason}
        onSignIn={(credentials) => settle(signIn(api, credentials))}
      />
    );
  } else if (state.status === "invitation") {
    const { link } = state;
    // Refused, the page shows where the person stands now: the link may be
    // dead, they may have signed in before the refusal, or the session the
    // page showed may have ended.
    const join = async (next: Promise<SessionState | "failed">) => {
      let joined: SessionState | "failed";
      try {
        joined = await next;
      } catch (error) {
        const now = await afterRefusal(api, link, error).catch(() => null);
        if (now) setOpened({ state: now, router: null });
        throw refusalToShow(error, state.user, now);
      }
      // Accepted: the link is used up, so its address is left for the app's
      // first page whatever happens next. What fails from here is the app's
      // own loading, or a session the browser did not keep (the sign-in
      // page says so); neither is a reason to send the invitation again.
      if (props.arrive) props.arrive();
      else arriveAtStart(props.history);
      setOpened(
        await open(props, joined).catch((reason: unknown) =>
          open(props, "failed", reason),
        ),
      );
    };
    page = (
      <InvitationPage
        invitation={state.invitation}
        user={state.user}
        onJoin={(account) => join(acceptInvitation(api, link, account))}
        onSignIn={(credentials) => join(signInToAccept(api, link, credentials))}
        onAccept={() => join(acceptInvitation(api, link))}
        onSignOut={async () => {
          await signOut(api);
          // Signed out, whatever the next look says: the page does not go
          // on showing the person.
          const now = await loadInvitation(api, link).catch(
            (): SessionState => ({ ...state, user: null }),
          );
          setOpened({ state: now, router: null });
        }}
        onLeave={props.leave ?? leaveToStart}
      />
    );
  } else if (state.status === "invitation-reopen") {
    page = <InvitationReopen onLeave={props.leave ?? leaveToStart} />;
  } else if (state.status === "organizations") {
    const { user } = state;
    page = (
      <Organizations
        user={user}
        organizations={state.organizations}
        onChoose={(orgId) => settle(chooseOrganization(api, user, orgId))}
        onSignOut={leave}
      />
    );
  } else if (state.status === "link-switch") {
    const { user, organization, current } = state;
    page = (
      <SwitchOrganization
        organization={organization.name}
        current={current}
        onSwitch={() =>
          settle(chooseOrganization(api, user, organization.orgId))
        }
        onLeave={props.leave ?? leaveToStart}
      />
    );
  } else if (state.status === "link-not-member") {
    page = (
      <NotYourOrganization
        user={state.user}
        onSignOut={async () => {
          await signOut(api);
          await settle(Promise.resolve({ status: "signed-out" }));
        }}
        onLeave={props.leave ?? leaveToStart}
      />
    );
  } else {
    page = router ? (
      <SessionRefresh.Provider value={() => settle(rereadSession(api))}>
        <RouterProvider router={router} />
      </SessionRefresh.Provider>
    ) : null;
  }
  return (
    <Providers i18n={props.i18n}>
      <ProfileSaver.Provider value={signedIn ? saveProfile : null}>
        {page}
      </ProfileSaver.Provider>
    </Providers>
  );
}
