import { readFileSync } from "node:fs";
import { id } from "@mediaapp/shared";

/**
 * The id of the web build this API was deployed with (#49), written by
 * `apps/web/build.ts` and read once at startup. Without the file, as in
 * development, or with anything else in it, there is none, and the web app
 * is never told of an update.
 */
export function readBuildId(
  file: URL = new URL("../../../build-id", import.meta.url),
): string | undefined {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
  return id.safeParse(text.trim()).data;
}
