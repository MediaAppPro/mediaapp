// A notification in words, on the server (#202): core's own types and a
// module's in both languages, the note, and what is said when the type's own
// line cannot be.
import { readFileSync } from "node:fs";
import {
  type Cache,
  CORE_NOTIFICATIONS,
  type NotificationToRender,
  defineModule,
  openSetup,
  renderNotification,
  setModuleEnabled,
} from "@mediaapp/core/host";
import { LOCALES, type Locale } from "@mediaapp/shared";
import type { FastifyInstance } from "fastify";
import {
  TEST_ORIGIN,
  type TestDatabase,
  buildTestApp,
  cookiesFrom,
  createTestCache,
  createTestDatabase,
} from "./testing.ts";

const PASSWORD = "correct horse battery";
const ITEM = "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0f90";
const STRANGER = "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0f99";

/** The sentences the inbox is held to as well (`notifications.test.tsx`). */
const samples = JSON.parse(
  readFileSync(
    new URL(
      "../../../packages/shared/src/notifications/samples.json",
      import.meta.url,
    ),
    "utf8",
  ),
) as ({
  type: string;
  params: NotificationToRender["params"];
} & Record<Locale, string>)[];

const notes = defineModule({
  id: "notes",
  notifications: {
    note_shared: {
      default: "on",
      scope: "workspace",
      kind: {
        line: {
          en: "{{actor}} shared the note “{{title}}” with you",
          ar: "شارك {{actor}} معك الملاحظة «{{title}}»",
        },
        to: ({ noteId }) => `/notes/list?note=${String(noteId)}`,
      },
    },
  },
});

/** Without the marks that keep a name's own direction. */
const plain = (text: string) => text.replaceAll(/[\u2068\u2069]/g, "");

describe("a notification rendered on the server", () => {
  let database: TestDatabase;
  let cache: Cache;
  let app: FastifyInstance;
  let orgId: string;
  let ana: string;
  let ben: string;

  const call = async (
    method: "GET" | "POST" | "PATCH",
    url: string,
    cookie: string,
    payload?: Record<string, unknown>,
  ) => {
    const response = await app.inject({
      method,
      url,
      headers: { origin: TEST_ORIGIN, cookie },
      ...(payload ? { payload } : {}),
    });
    if (response.statusCode >= 300) {
      throw new Error(`${url}: ${response.statusCode} ${response.body}`);
    }
    return response;
  };
  const idOf = async (cookie: string) =>
    (await call("GET", "/api/auth/get-session", cookie)).json().user
      .id as string;

  const turnNotes = (on: boolean) =>
    setModuleEnabled(
      { db: database.client.db, cache },
      app.modules,
      orgId,
      "notes",
      on,
    );

  /** What `reader` is told, `ben` unless another is named. */
  const render = (
    fields: Partial<NotificationToRender>,
    locale: Locale,
    reader = ben,
  ) =>
    renderNotification(
      database.client.db,
      app.modules,
      { orgId, userId: reader },
      {
        type: "notes.note_shared",
        moduleId: "notes",
        actorId: ana,
        params: { title: "Lighting plan" },
        target: { route: "note", params: { noteId: "n1" } },
        workspace: null,
        ...fields,
      },
      locale,
    );

  beforeAll(async () => {
    database = await createTestDatabase();
    cache = await createTestCache();
    app = buildTestApp(database.client, cache, {}, {}, [notes]);
    const setup = await call("POST", "/api/setup", "", {
      token: await openSetup(database.client.db),
      email: "zainab@example.com",
      name: "Zainab Mostafavi",
      password: PASSWORD,
      organization: { name: "Northern Studio", slug: "north" },
    });
    orgId = setup.json().orgId;
    const owner = cookiesFrom(setup.headers["set-cookie"]);
    ana = await idOf(owner);

    const invited = await call(
      "POST",
      "/api/organizations/current/invitations",
      owner,
      { email: "ben@example.com", role: "member" },
    );
    const link = new URLSearchParams(
      new URL(invited.json().link, "http://app").hash.slice(1),
    );
    const joined = await call("POST", "/api/invitations/accept", "", {
      org: link.get("org"),
      token: link.get("token"),
      name: "Ben",
      password: PASSWORD,
    });
    ben = await idOf(cookiesFrom(joined.headers["set-cookie"]));
    // Workspaces 1 and 2, which only the owner can open; 2 is archived.
    for (const name of ["Sport", "Old"]) {
      const made = await call(
        "POST",
        "/api/organizations/current/workspaces",
        owner,
        { name },
      );
      if (name === "Old") {
        await call(
          "PATCH",
          `/api/organizations/current/workspaces/${made.json().number}`,
          owner,
          { archived: true },
        );
      }
    }
  });

  beforeEach(() => turnNotes(true));

  afterAll(async () => {
    await app.close();
    cache.disconnect();
    await database.drop();
  });

  it("has a sample of every type core sends", () => {
    expect([...new Set(samples.map(({ type }) => type))].sort()).toEqual(
      Object.keys(CORE_NOTIFICATIONS).sort(),
    );
  });

  for (const locale of LOCALES) {
    it(`says what the inbox says for each of core's types (${locale})`, async () => {
      for (const { type, params, ...lines } of samples) {
        const about = "item" in params;
        const said = await render(
          {
            type: `core.${type}`,
            moduleId: "core",
            params,
            target: about ? { route: "item", params: { itemId: ITEM } } : null,
          },
          locale,
        );
        expect({ ...said, text: plain(said.text) }).toEqual({
          text: lines[locale],
          note: params["note"] ?? null,
          link: about ? `/items/${ITEM}` : null,
        });
        expect(said.text).not.toMatch(/[\u0660-\u0669\u06F0-\u06F9]/);
      }
    });
  }

  it("keeps a note as it was written, markup and right-to-left text too", async () => {
    for (const note of [
      '<script>alert("x")</script> &amp; <a href="https://x.test">x</a>',
      "أعد المشهد 3 <b>قبل</b> الظهر\nثم أرسله",
    ]) {
      for (const locale of LOCALES) {
        const said = await render(
          {
            type: "core.workflow_item_returned",
            moduleId: "core",
            params: { item: "Plan", step: 2, note },
          },
          locale,
        );
        expect(said.note).toBe(note);
        expect(said.text).not.toContain(note);
      }
    }
  });

  it("says a module's type in the module's words", async () => {
    const en = await render({}, "en");
    expect(plain(en.text)).toBe(
      "Zainab Mostafavi shared the note “Lighting plan” with you",
    );
    expect(en.link).toBe("/notes/list?note=n1");
    expect(en.note).toBeNull();
    expect(plain((await render({}, "ar")).text)).toBe(
      "شارك Zainab Mostafavi معك الملاحظة «Lighting plan»",
    );
    // Someone who has left, or was never here.
    expect(plain((await render({ actorId: STRANGER }, "en")).text)).toBe(
      "A member shared the note “Lighting plan” with you",
    );
  });

  it("links into the workspace it is about, while the reader can open it", async () => {
    const sport = { number: 1, key: null, name: "Sport" };
    const old = { number: 2, key: null, name: "Old" };
    const at = async (workspace: typeof sport, reader: string) =>
      (await render({ workspace }, "en", reader)).link;
    expect(await at(sport, ana)).toBe("/w/1/notes/list?note=n1");
    expect(await at(sport, ben)).toBe("/notes/list?note=n1");
    expect(await at(old, ana)).toBe("/notes/list?note=n1");
  });

  describe("without a line of its own", () => {
    const said = async (
      fields: Partial<NotificationToRender>,
      reader?: string,
    ) => {
      const [en, ar] = await Promise.all(
        LOCALES.map((locale) => render(fields, locale, reader)),
      );
      for (const one of [en, ar]) {
        expect(one?.link).toBeNull();
        expect(one?.text).not.toContain("note_");
        expect(one?.text).not.toContain("{{");
      }
      return [plain(en?.text ?? ""), plain(ar?.text ?? "")];
    };

    it("names the item, or else the organization, while its module is off", async () => {
      await turnNotes(false);
      expect(await said({ params: { item: "Plan" } })).toEqual([
        "There is news about “Plan”",
        "هناك جديد عن «Plan»",
      ]);
      expect(await said({})).toEqual([
        "There is news in Northern Studio",
        "هناك جديد في Northern Studio",
      ]);
    });

    it("does the same for a type nobody declares", async () => {
      for (const fields of [
        { type: "notes.note_moved" },
        { type: "notes.constructor" },
        { type: "gone.note_shared", moduleId: "gone" },
        // One that claims another module's name.
        { type: "notes.note_shared", moduleId: "core" },
      ]) {
        expect((await said(fields))[0]).toBe(
          "There is news in Northern Studio",
        );
      }
    });

    it("names the workspace only to someone who can open it", async () => {
      await turnNotes(false);
      const workspace = { number: 1, key: null, name: "Sport" };
      expect((await said({ workspace }, ana))[0]).toBe(
        "There is news in Sport",
      );
      expect((await said({ workspace }, ben))[0]).toBe(
        "There is news in Northern Studio",
      );
    });

    it("does so when a value the line needs is missing", async () => {
      const { text, link } = await render({ params: { item: "Plan" } }, "en");
      expect(plain(text)).toBe("There is news about “Plan”");
      // Where it leads is still known.
      expect(link).toBe("/notes/list?note=n1");
    });
  });
});
