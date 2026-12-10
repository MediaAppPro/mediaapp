// The theme against the visual direction. ui-direction-f.md is the
// specification; globals.css must carry every value in its tables, so the
// two cannot drift apart unnoticed.
import { readFileSync } from "node:fs";

const read = (path: string) =>
  readFileSync(new URL(path, import.meta.url), "utf8");

const spec = read("../ui-direction-f.md");
const theme = read("./styles/globals.css");

/** The rows of the spec's tables: "| `shell` | `#EFEEF1` | `#0A0A0B` | ..." */
function rows(): string[][] {
  return spec
    .split("\n")
    .filter((line) => line.startsWith("|"))
    .map((line) =>
      line
        .split("|")
        .slice(1, -1)
        .map((cell) => cell.trim().replaceAll("`", "")),
    );
}

/** "cubic-bezier(.22, 1, .36, 1)" and "150ms (press, scale)" as CSS writes them. */
function cssValue(value: string): string {
  const [first = ""] = value.split(" (");
  return first.replaceAll(/(?<![\d.])\.(\d)/g, "0.$1");
}

describe("the theme", () => {
  it("has every colour of the direction, light and dark", () => {
    const colours = rows().filter(
      ([, light, dark]) =>
        /^#[0-9A-F]{6}$/i.test(light ?? "") &&
        /^#[0-9A-F]{6}$/i.test(dark ?? ""),
    );
    // 13 surface and text tokens, 5 workflow stages.
    expect(colours).toHaveLength(18);
    for (const [token, light, dark] of colours) {
      const pair = `light-dark(${light}, ${dark})`.toLowerCase();
      expect([token, theme.includes(pair)]).toEqual([token, true]);
    }
  });

  it("gives each workflow stage its own variable", () => {
    for (const stage of ["script", "shoot", "edit", "review", "publish"]) {
      expect(theme).toContain(`--stage-${stage}: light-dark(`);
      expect(theme).toContain(`--color-stage-${stage}: var(--stage-${stage})`);
    }
  });

  it("has the motion tokens", () => {
    const variables: Record<string, string> = {
      "ease-out": "--ease-out",
      "ease-spring": "--ease-spring",
      "dur-fast": "--transition-duration-fast",
      "dur-base": "--transition-duration-base",
      "dur-glide": "--transition-duration-glide",
      "dur-enter": "--transition-duration-enter",
    };
    const tokens = rows().filter(([token]) => (token ?? "") in variables);
    expect(tokens).toHaveLength(Object.keys(variables).length);
    for (const [token = "", value = ""] of tokens) {
      expect(theme).toContain(`${variables[token]}: ${cssValue(value)};`);
    }
  });

  it("has the rim and the lift, with the values of both schemes", () => {
    const flat = theme.replaceAll(/\s+/g, " ");
    for (const part of [
      "inset 1px 1px 0 0 light-dark(rgb(255 255 255 / 0.95), rgb(255 255 255 / 0.09))",
      "inset -1px -1px 0 0 light-dark(rgb(255 255 255 / 0.55), rgb(255 255 255 / 0.03))",
      "0 10px 28px -14px light-dark(rgb(27 26 30 / 0.28), transparent)",
      "0 12px 30px -14px light-dark(transparent, rgb(0 0 0 / 0.7))",
    ]) {
      expect(flat).toContain(part);
    }
  });

  it("follows the system colour scheme unless the page chooses one", () => {
    const flat = theme.replaceAll(/\s+/g, " ");
    expect(flat).toContain(":root { color-scheme: light dark;");
    expect(flat).toContain(".light { color-scheme: light; }");
    expect(flat).toContain(".dark { color-scheme: dark; }");
  });

  it("turns all motion off for people who ask for less", () => {
    const flat = theme.replaceAll(/\s+/g, " ");
    expect(flat).toContain(
      "@media (prefers-reduced-motion: reduce) { *, ::before, ::after { animation: none !important; transition: none !important;",
    );
  });

  it("serves its own fonts", () => {
    const fonts = read("./styles/fonts.css");
    expect(theme).toContain('"Geist", "IBM Plex Sans Arabic"');
    const urls = [...fonts.matchAll(/url\("([^"]+)"\)/g)].map(
      ([, url = ""]) => url,
    );
    expect(urls.length).toBeGreaterThan(0);
    for (const url of urls) {
      // A file in this package, never another host.
      expect(url.startsWith("../fonts/")).toBe(true);
      expect(
        readFileSync(new URL(`./styles/${url}`, import.meta.url)).length,
      ).toBeGreaterThan(1000);
    }
  });
});
