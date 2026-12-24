// Without a web DSN the browser downloads no Sentry code (#140): the SDK is
// loaded with a dynamic `import()` only, so Vite puts it in a chunk of its
// own. A stray static import would pull it into what the page loads first;
// this builds the app and checks those files. The same build carries the id
// the API is given (#49).
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { buildWeb } from "./build-web.ts";

const SENTRY = /sentry/i;

describe("the built web app", () => {
  let folder = "";
  let out = "";
  const read = (file: string) => readFileSync(join(out, file), "utf8");

  beforeAll(async () => {
    folder = mkdtempSync(join(tmpdir(), "mediaapp-web-"));
    out = join(folder, "dist");
    await buildWeb({
      idFile: pathToFileURL(join(folder, "build-id")),
      config: { logLevel: "error", build: { outDir: out, emptyOutDir: true } },
    });
  }, 180_000);

  afterAll(() => {
    if (folder) rmSync(folder, { recursive: true, force: true });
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

  it("carries the id written for the API, in one script", () => {
    const id = readFileSync(join(folder, "build-id"), "utf8").trim();
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    const holding = readdirSync(out, { recursive: true, encoding: "utf8" })
      .filter((file) => /\.(js|html|css)$/.test(file))
      .filter((file) => read(file).includes(id));
    expect(holding).toEqual([expect.stringMatching(/^assets.+\.js$/)]);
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
