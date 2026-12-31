// The profile in the web app (#50): its language and colour scheme apply
// after signing in and are kept on the device, changes are saved to it, and
// its page. The router loads in memory against a made-up API and React
// renders to a string; typing and pressing are checked in a browser.
import {
  type Bootstrap,
  ITEM_PERMISSIONS,
  type Locale,
  type Profile,
  profileRoutes,
} from "@mediaapp/shared";
import { createMemoryHistory } from "@tanstack/react-router";
import { renderToString } from "react-dom/server";
import type { Api } from "./api.ts";
import { App, open } from "./app.tsx";
import { createI18n } from "./i18n.ts";
import {
  LOCALE_KEY,
  THEME_KEY,
  type Store,
  applyTheme,
  themeOf,
} from "./preferences.ts";
import { applyProfile } from "./profile.ts";
import { createSaveProfile } from "./profile-saver.ts";
import { createAppRouter } from "./router.tsx";

const user = {
  id: "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0c10",
  name: "Sara",
  email: "sara@example.test",
};

const member: Bootstrap = {
  orgId: "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0c12",
  orgName: "Northern Studio",
  role: "member",
  primaryOwner: false,
  modules: [],
  permissions: [ITEM_PERMISSIONS.read],
  emailSettings: false,
  workspaces: [],
  workspace: null,
  manageMembersIn: [],
  leadsTeam: false,
  severalWorkspaces: false,
};

function memoryStore(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  const store: Store = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => void values.set(key, value),
    removeItem: (key) => void values.delete(key),
  };
  return { store, values };
}

function rootElement(...initial: string[]) {
  const set = new Set(initial);
  const classList = {
    contains: (name: string) => set.has(name),
    toggle(name: string, force?: boolean) {
      if (force) set.add(name);
      else set.delete(name);
      return set.has(name);
    },
  } as DOMTokenList;
  return { classList };
}

describe("the profile's choices after signing in", () => {
  it("apply, and are kept on the device for the next visit", async () => {
    const i18n = await createI18n("en", []);
    const { store, values } = memoryStore({ [THEME_KEY]: "light" });
    const root = rootElement("light");
    await applyProfile(
      i18n,
      { locale: "ar", colorScheme: "dark" },
      { root, store },
    );
    expect(i18n.language).toBe("ar");
    expect(themeOf(root)).toBe("dark");
    expect(values.get(THEME_KEY)).toBe("dark");
    expect(values.get(LOCALE_KEY)).toBe("ar");

    // "System" is a choice too: it takes the device's own away.
    await applyProfile(
      i18n,
      { locale: "ar", colorScheme: "system" },
      { root, store },
    );
    expect(themeOf(root)).toBe("system");
    expect(values.has(THEME_KEY)).toBe(false);
  });

  it("leave the device's own where the profile has none", async () => {
    const i18n = await createI18n("ar", []);
    const { store, values } = memoryStore({
      [THEME_KEY]: "dark",
      [LOCALE_KEY]: "ar",
    });
    const root = rootElement();
    applyTheme(root, "dark");
    for (const choices of [
      { locale: null, colorScheme: null },
      // A session cached before the profile had them.
      {},
    ]) {
      await applyProfile(i18n, choices, { root, store });
      expect(i18n.language).toBe("ar");
      expect(themeOf(root)).toBe("dark");
      expect(Object.fromEntries(values)).toEqual({
        [THEME_KEY]: "dark",
        [LOCALE_KEY]: "ar",
      });
    }
  });

  it("open the organization choice in the profile's language", async () => {
    const i18n = await createI18n("en", []);
    const opened = await open(
      { i18n, modules: [], api: (async () => undefined) as unknown as Api },
      {
        status: "organizations",
        user: { ...user, locale: "ar" },
        organizations: [],
      },
    );
    expect(opened.state).toMatchObject({ status: "organizations" });
    expect(i18n.language).toBe("ar");
  });
});

describe("saving to the profile", () => {
  it("sends only what changed and hands on the saved profile", async () => {
    const calls: unknown[][] = [];
    const saved: Profile = {
      ...user,
      locale: "ar",
      colorScheme: null,
    };
    const api = (async (route: unknown, input?: unknown) => {
      calls.push([route, input]);
      return saved;
    }) as Api;
    const heard: Profile[] = [];
    const save = createSaveProfile(api, (profile) => heard.push(profile));
    expect(await save({ locale: "ar" })).toEqual(saved);
    expect(calls).toEqual([
      [profileRoutes.updateProfile, { body: { locale: "ar" } }],
    ]);
    expect(heard).toEqual([saved]);
  });

  it("sends quick changes one after another, in the order they were made", async () => {
    const sent: unknown[] = [];
    const answers: (() => void)[] = [];
    const api = ((_route: unknown, input?: { body?: object }) => {
      sent.push(input?.body);
      return new Promise((resolve) => {
        answers.push(() => resolve({ ...user, locale: null, ...input?.body }));
      });
    }) as unknown as Api;
    const save = createSaveProfile(api, () => undefined);
    const first = save({ colorScheme: "dark" });
    const second = save({ colorScheme: "system" });
    await Promise.resolve();
    // The second waits for the first to be answered.
    expect(sent).toEqual([{ colorScheme: "dark" }]);
    answers[0]?.();
    await first;
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(sent).toEqual([{ colorScheme: "dark" }, { colorScheme: "system" }]);
    answers[1]?.();
    expect((await second).colorScheme).toBe("system");
  });

  it("hands nothing on when the profile refuses", async () => {
    const refusal = new Error("refused");
    const api = (async () => {
      throw refusal;
    }) as Api;
    const onSaved = vi.fn();
    const save = createSaveProfile(api, onSaved);
    await expect(save({ name: "" })).rejects.toBe(refusal);
    expect(onSaved).not.toHaveBeenCalled();
  });
});

async function renderProfile(locale: Locale) {
  const i18n = await createI18n(locale, []);
  const profile: Profile = { ...user, locale, colorScheme: "dark" };
  const api = (async (route: unknown) => {
    if (route === profileRoutes.getProfile) return profile;
    throw new Error("no such route in the test");
  }) as Api;
  const router = createAppRouter({
    modules: [],
    bootstrap: member,
    user,
    api,
    history: createMemoryHistory({ initialEntries: ["/account/profile"] }),
  });
  await router.load();
  return renderToString(<App i18n={i18n} router={router} />);
}

describe("the profile page", () => {
  it("shows the name to change, the email, the language and the appearance", async () => {
    const html = await renderProfile("en");
    expect(html).toMatch(/<h1[^>]*>Profile<\/h1>/);
    expect(html).toMatch(/<input[^>]*name="name"[^>]*value="Sara"/);
    expect(html).toContain('autoComplete="name"');
    expect(html).toContain(">sara@example.test<");
    expect(html).toContain(">Save<");
    expect(html).toMatch(/<h2[^>]*>Language<\/h2>/);
    expect(html).toContain('lang="ar"');
    expect(html).toMatch(/<h2[^>]*>Appearance<\/h2>/);
    for (const option of ["Light", "Dark", "System"]) {
      expect(html).toContain(`>${option}<`);
    }
  });

  it("is in Arabic too", async () => {
    const html = await renderProfile("ar");
    expect(html).toMatch(/<h1[^>]*>الملف الشخصي<\/h1>/);
    expect(html).toContain(">حفظ<");
    expect(html).toMatch(/<h2[^>]*>المظهر<\/h2>/);
  });
});
