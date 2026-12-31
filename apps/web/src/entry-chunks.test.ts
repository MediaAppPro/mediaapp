// Without a web DSN the browser downloads no Sentry code (#140): the SDK is
// loaded with a dynamic `import()` only, so Vite puts it in a chunk of its
// own. The canvas of a workflow (#173) and its library come the same way,
// when the canvas is opened. A stray static import would pull either into
// what the page loads first; this builds the app and checks those files. The
// same build carries the id the API is given (#49).
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { buildWeb } from "./build-web.ts";

const SENTRY = /sentry/i;
/** In the library's own code and styles, whatever else is minified. */
const CANVAS = /react-flow__(node|pane)/;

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

  it("loads no Sentry code and no canvas with the page", () => {
    const html = read("index.html");
    const entries = [
      ...html.matchAll(
        /<script[^>]+src="\/([^"]+)"|<link[^>]+rel="(?:modulepreload|stylesheet)"[^>]+href="\/([^"]+)"/g,
      ),
    ].map((match) => match[1] ?? match[2] ?? "");
    for (const kind of [/\.js$/, /\.css$/]) {
      expect(entries.some((entry) => kind.test(entry))).toBe(true);
    }
    for (const entry of entries) {
      const code = read(entry);
      expect({
        entry,
        sentry: SENTRY.test(code),
        canvas: CANVAS.test(code),
      }).toEqual({ entry, sentry: false, canvas: false });
    }
  });

  it("puts the canvas in files of its own", () => {
    const withCanvas = readdirSync(join(out, "assets")).filter((file) =>
      CANVAS.test(read(`assets/${file}`)),
    );
    expect(
      withCanvas.map((file) => file.replace(/-[\w-]{8}\./, ".")).sort(),
    ).toEqual(["workflow-canvas.css", "workflow-canvas.js"]);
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
