// Without a web DSN the browser downloads no Sentry code (#140): the SDK is
// loaded with a dynamic `import()` only, so Vite puts it in a chunk of its
// own. A stray static import would pull it into what the page loads first;
// this builds the app and checks those files.
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";

const root = fileURLToPath(new URL("..", import.meta.url));
const SENTRY = /sentry/i;

describe("the built web app", () => {
  let out = "";
  const read = (file: string) => readFileSync(join(out, file), "utf8");

  beforeAll(async () => {
    out = mkdtempSync(join(tmpdir(), "mediaapp-web-"));
    await build({
      root,
      configFile: `${root}/vite.config.ts`,
      logLevel: "error",
      build: { outDir: out, emptyOutDir: true },
    });
  }, 180_000);

  afterAll(() => {
    if (out) rmSync(out, { recursive: true, force: true });
  });

  it("loads no Sentry code with the page", () => {
    const html = read("index.html");
    const entries = [
      ...html.matchAll(
        /<script[^>]+src="\/([^"]+)"|<link[^>]+rel="modulepreload"[^>]+href="\/([^"]+)"/g,
      ),
    ].map((match) => match[1] ?? match[2] ?? "");
    expect(entries.length).toBeGreaterThan(0);
    for (const entry of entries) {
      expect({ entry, sentry: SENTRY.test(read(entry)) }).toEqual({
        entry,
        sentry: false,
      });
    }
  });

  it("puts the SDK in one chunk of its own", () => {
    const withSentry = readdirSync(join(out, "assets")).filter(
      (file) => file.endsWith(".js") && SENTRY.test(read(`assets/${file}`)),
    );
    expect(withSentry).toEqual([
      expect.stringMatching(/^error-reporting-.+\.js$/) as unknown,
    ]);
  });
});
