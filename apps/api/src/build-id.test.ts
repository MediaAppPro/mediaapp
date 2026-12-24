import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { readBuildId } from "./build-id.ts";

describe("the build id file", () => {
  let folder: string;

  beforeAll(() => {
    folder = mkdtempSync(join(tmpdir(), "mediaapp-build-id-"));
  });
  afterAll(() => rmSync(folder, { recursive: true, force: true }));

  const reading = (text: string) => {
    const file = join(folder, "build-id");
    writeFileSync(file, text);
    return readBuildId(pathToFileURL(file));
  };

  it("gives the id the web build wrote", () => {
    const id = "5f0e4c7a-3a52-4b0e-9a57-1b1f0c1d2e3f";
    expect(reading(`${id}\n`)).toBe(id);
  });

  it("gives none without the file, or with anything else in it", () => {
    expect(readBuildId(pathToFileURL(join(folder, "missing")))).toBeUndefined();
    expect(reading("")).toBeUndefined();
    expect(reading("0.0.0")).toBeUndefined();
  });
});
