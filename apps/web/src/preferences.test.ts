import { readFileSync } from "node:fs";
import { resolveLocale } from "./locale.ts";
import {
  LOCALE_KEY,
  THEME_KEY,
  type Store,
  applyTheme,
  readLocale,
  saveLocale,
  saveTheme,
  themeOf,
} from "./preferences.ts";

function memoryStore(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  const store: Store = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => void values.set(key, value),
    removeItem: (key) => void values.delete(key),
  };
  return { store, values };
}

/** A browser that refuses storage, as some do in private windows. */
const blocked: Store = {
  getItem: () => {
    throw new Error("blocked");
  },
  setItem: () => {
    throw new Error("blocked");
  },
  removeItem: () => {
    throw new Error("blocked");
  },
};

function classes(...initial: string[]) {
  const set = new Set(initial);
  const classList = {
    contains: (name: string) => set.has(name),
    toggle(name: string, force?: boolean) {
      if (force) set.add(name);
      else set.delete(name);
      return set.has(name);
    },
  } as DOMTokenList;
  return { root: { classList }, set };
}

describe("the colour scheme", () => {
  it("is remembered, and forgotten when set back to the system", () => {
    const { store, values } = memoryStore();
    saveTheme(store, "dark");
    expect(values.get(THEME_KEY)).toBe("dark");
    saveTheme(store, "system");
    expect(values.has(THEME_KEY)).toBe(false);
  });

  it("is one class on the root element, or none to follow the system", () => {
    const { root, set } = classes("isolate");
    expect(themeOf(root)).toBe("system");
    applyTheme(root, "dark");
    expect([...set]).toEqual(["isolate", "dark"]);
    expect(themeOf(root)).toBe("dark");
    applyTheme(root, "light");
    expect([...set]).toEqual(["isolate", "light"]);
    expect(themeOf(root)).toBe("light");
    applyTheme(root, "system");
    expect([...set]).toEqual(["isolate"]);
  });

  it("is applied by each page from the same key, before the app loads", () => {
    const pages = ["../index.html", "../preview.html", "../layout.html"];
    const scripts = pages.map((page) => {
      const html = readFileSync(new URL(page, import.meta.url), "utf8");
      const at = html.indexOf(`localStorage.getItem("${THEME_KEY}")`);
      expect(at).toBeGreaterThan(-1);
      // In the head, ahead of the page's own script.
      expect(at).toBeLessThan(html.indexOf("</head>"));
      expect(at).toBeLessThan(html.indexOf('type="module"'));
      return html.slice(html.indexOf("<script>"), html.indexOf("</script>"));
    });
    // The app and the two development pages carry the same script.
    expect(scripts[1]).toBe(scripts[0]);
    expect(scripts[2]).toBe(scripts[0]);
  });
});

describe("the language", () => {
  it("comes from the browser until one is chosen", () => {
    const { store } = memoryStore();
    expect(readLocale(store)).toEqual([]);
    expect(resolveLocale([...readLocale(store), "en-US", "ar"])).toBe("en");
  });

  it("is remembered, ahead of the browser's own", () => {
    const { store, values } = memoryStore();
    saveLocale(store, "ar");
    expect(values.get(LOCALE_KEY)).toBe("ar");
    expect(resolveLocale([...readLocale(store), "en-US"])).toBe("ar");
  });

  it("ignores a saved language the app does not have", () => {
    expect(readLocale(memoryStore({ [LOCALE_KEY]: "fr" }).store)).toEqual([]);
  });
});

describe("a browser that blocks storage", () => {
  it("falls back to the defaults and does not throw", () => {
    expect(readLocale(blocked)).toEqual([]);
    expect(() => saveTheme(blocked, "dark")).not.toThrow();
    expect(() => saveLocale(blocked, "ar")).not.toThrow();
  });
});
