// Builds the web app with an id of its own (#49). The id is compiled into
// the app and written to a file the API reads when it starts, so both know
// it from one build. It is random: it says nothing about the version or the
// commit. `vite` on its own, as in development, gives no id.
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { type InlineConfig, build } from "vite";

const root = fileURLToPath(new URL("..", import.meta.url));

export async function buildWeb(options: {
  /** Where the id goes, for the API. Never in the served folder. */
  idFile: string | URL;
  config?: InlineConfig;
}): Promise<string> {
  const id = randomUUID();
  await build({
    root,
    configFile: `${root}/vite.config.ts`,
    ...options.config,
    define: { "import.meta.env.VITE_BUILD_ID": JSON.stringify(id) },
  });
  writeFileSync(options.idFile, `${id}\n`);
  return id;
}
