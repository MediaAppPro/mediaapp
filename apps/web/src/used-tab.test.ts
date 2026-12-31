// A tab that another person worked in before (#149): whoever signs in next
// lands in their own workspace, never in the one the tab still names. The
// steps before the app and the app itself share the page's address and
// storage, which only a browser has, so this test opens the web app's
// development server in the Chrome installed on the machine, as the layout
// test does. The API is made up: it answers the page's requests here.
import { fileURLToPath } from "node:url";
import {
  type Bootstrap,
  type SessionUser,
  WORKSPACE_HEADER,
  WORKSPACE_UNAVAILABLE,
} from "@mediaapp/shared";
import { type Browser, type Page, chromium } from "playwright-core";
import { type ViteDevServer, createServer } from "vite";
import { MAIN, NEWS, inWorkspace } from "./fixtures/workspaces.ts";
import { TAB_WORKSPACE_KEY, deviceWorkspaceKey } from "./workspace-choice.ts";

const root = fileURLToPath(new URL("..", import.meta.url));

/** Who worked in the tab before, in Evening News. */
const BEFORE = "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0c01";
/** Who comes next. They can open the main workspace only. */
const next: SessionUser = {
  id: "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0c02",
  name: "Nadia",
  email: "nadia@example.com",
};
const ORG = "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0c12";
const PASSWORD = "correct horse battery";
const INVITE = `invite#org=${ORG}&token=one-time-secret`;

const bootstrap: Bootstrap = {
  orgId: ORG,
  orgName: "Northern Studio",
  role: "member",
  primaryOwner: false,
  modules: [],
  permissions: [],
  emailSettings: false,
  manageMembersIn: [],
  leadsTeam: false,
  severalWorkspaces: true,
  ...inWorkspace(null, [MAIN]),
};

let server: ViteDevServer;
let browser: Browser;
let address: string;

beforeAll(async () => {
  server = await createServer({
    root,
    configFile: `${root}/vite.config.ts`,
    logLevel: "error",
    // Its own cache: the other browser tests' servers run at the same time.
    cacheDir: `${root}/node_modules/.vite-used-tab`,
    server: { port: 5299, strictPort: false, forwardConsole: false },
    optimizeDeps: { entries: ["index.html"] },
  });
  await server.listen();
  address = server.resolvedUrls?.local[0] ?? "";
  browser = await chromium.launch({ channel: "chrome", headless: true });
}, 120_000);

afterAll(async () => {
  await browser?.close();
  await server?.close();
});

/**
 * The API for `next`, signed in from the start or once they sign in or
 * accept. Like the real one, it refuses a workspace they cannot open, and
 * only where an organization's data is read.
 */
async function serve(page: Page, start: { signedIn: boolean }) {
  let { signedIn } = start;
  const refusal = (status: number, code: string) => ({
    status,
    json: { code, params: {} },
  });
  await page.route(
    (url) => url.pathname.startsWith("/api/"),
    async (route) => {
      const request = route.request();
      const { pathname } = new URL(request.url());
      const named = request.headers()[WORKSPACE_HEADER];
      const answer = () => {
        switch (`${request.method()} ${pathname}`) {
          case "GET /api/error-reporting":
            return { json: null };
          case "GET /api/setup":
            return { json: { open: false } };
          case "GET /api/auth/get-session":
            return { json: signedIn ? { user: next } : null };
          case "POST /api/invitations/preview":
            return {
              json: {
                email: next.email,
                role: "member",
                organizationName: "North Studio",
              },
            };
          case "POST /api/auth/sign-in/email":
            signedIn = true;
            return { json: { user: next } };
          case "POST /api/invitations/accept":
            signedIn = true;
            return { json: { orgId: ORG, role: "member" } };
          case "GET /api/organizations/current/bootstrap":
            if (!signedIn) return refusal(401, "error.auth.unauthenticated");
            if (named !== undefined && named !== MAIN.id) {
              return refusal(403, WORKSPACE_UNAVAILABLE);
            }
            return {
              json: named ? { ...bootstrap, ...inWorkspace(MAIN) } : bootstrap,
            };
          case "GET /api/notifications/unread-count":
            return { json: { count: 0 } };
          default:
            return refusal(404, "error.route.not_found");
        }
      };
      await route.fulfill(answer());
    },
  );
}

/** Opens `path` in a tab that `owner` worked in before, in Evening News. */
async function usedTab(
  path: string,
  options: { signedIn: boolean; owner?: string },
): Promise<Page> {
  const context = await browser.newContext({ locale: "en-US" });
  const page = await context.newPage();
  await serve(page, options);
  const owner = options.owner ?? BEFORE;
  await page.addInitScript(
    ([tab, device, value, id]) => {
      sessionStorage.setItem(tab, value);
      localStorage.setItem(device, id);
    },
    [
      TAB_WORKSPACE_KEY,
      deviceWorkspaceKey(owner),
      `${owner} ${NEWS.id}`,
      NEWS.id,
    ] as const,
  );
  await page.goto(`${address}${path}`);
  return page;
}

/** What the person sees and what the tab and the device keep. */
async function landing(page: Page) {
  // The page before the app gives way to one of these two.
  const heading = page.getByRole("heading", {
    level: 1,
    name: /^(Home|Page not found)$/,
  });
  await heading.waitFor();
  return {
    heading: await heading.innerText(),
    path: await page.evaluate(() => location.pathname + location.hash),
    ...(await page.evaluate(
      ([tab, device]) => ({
        tab: sessionStorage.getItem(tab),
        before: localStorage.getItem(device),
      }),
      [TAB_WORKSPACE_KEY, deviceWorkspaceKey(BEFORE)] as const,
    )),
  };
}

const HOME = {
  heading: "Home",
  path: "/",
  tab: `${next.id} ${MAIN.id}`,
  // The person before finds their last workspace again when they return.
  before: NEWS.id,
};

/** What the tab's address and history hold. */
const kept = (page: Page) =>
  page.evaluate(() => ({
    address: location.href,
    state: JSON.stringify(history.state),
    entries: history.length,
  }));

describe("an invitation link in the address", () => {
  it("is gone once read, and a reload asks for the link again", async () => {
    const page = await usedTab(INVITE, { signedIn: false });
    try {
      const join = page.getByRole("button", {
        name: "Create account and join",
      });
      await join.waitFor();
      await page.waitForURL(`${address}invite`);
      const { address: shown, state, entries } = await kept(page);
      expect(shown).toBe(`${address}invite`);
      expect(state).not.toContain("one-time-secret");

      await page.reload();
      const again = page.getByRole("heading", {
        name: "Open your invitation link again",
      });
      await again.waitFor();
      expect((await kept(page)).entries).toBe(entries);

      // The same link opened in this tab again shows the invitation.
      await page.evaluate((link) => {
        location.href = `/${link}`;
      }, INVITE);
      await join.waitFor();
      await page.waitForURL(`${address}invite`);
    } finally {
      await page.context().close();
    }
  }, 60_000);
});

describe("a tab another person worked in", () => {
  it("opens the home page for someone who creates an account to join", async () => {
    const page = await usedTab(INVITE, { signedIn: false });
    try {
      await page.getByLabel("Name", { exact: true }).fill(next.name);
      await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
      await page
        .getByRole("button", { name: "Create account and join" })
        .click();
      expect(await landing(page)).toEqual(HOME);
    } finally {
      await page.context().close();
    }
  }, 60_000);

  it("opens the home page for someone who joins with an existing account", async () => {
    const page = await usedTab(INVITE, { signedIn: false });
    try {
      await page
        .getByRole("button", { name: "I already have an account" })
        .click();
      await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
      await page.getByRole("button", { name: "Sign in and join" }).click();
      expect(await landing(page)).toEqual(HOME);
    } finally {
      await page.context().close();
    }
  }, 60_000);

  it("opens the home page for someone signed in whose tab works in another organization", async () => {
    const page = await usedTab(INVITE, { signedIn: true, owner: next.id });
    try {
      await page.getByRole("button", { name: "Accept invitation" }).click();
      expect(await landing(page)).toEqual({ ...HOME, before: null });
    } finally {
      await page.context().close();
    }
  }, 60_000);

  it("opens the home page for another person who signs in", async () => {
    const page = await usedTab("", { signedIn: false });
    try {
      await page.getByLabel("Email", { exact: true }).fill(next.email);
      await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
      await page.getByRole("button", { name: "Sign in", exact: true }).click();
      expect(await landing(page)).toEqual(HOME);
    } finally {
      await page.context().close();
    }
  }, 60_000);
});
