// Core labels every permission it declares, in both languages, for
// Settings → Roles (module contract, section 7): `app.permission.<key>`.
import { readFileSync } from "node:fs";
import { CORE_PERMISSIONS } from "@mediaapp/core/host";
import { LOCALES } from "@mediaapp/shared";

const messages = (locale: string): Record<string, string> =>
  JSON.parse(
    readFileSync(
      new URL(`../../web/src/messages/${locale}.json`, import.meta.url),
      "utf8",
    ),
  ) as Record<string, string>;

describe("core's permission labels", () => {
  for (const locale of LOCALES) {
    it(`labels every permission core declares, in ${locale}`, () => {
      const loaded = messages(locale);
      const missing = CORE_PERMISSIONS.map(({ key }) => key).filter(
        (key) => !loaded[`app.permission.${key}`]?.trim(),
      );
      expect(missing).toEqual([]);
    });
  }
});
