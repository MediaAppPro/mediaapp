import {
  CORE_NOTIFICATION_KINDS,
  LOCALES,
  type NotificationKind,
  type NotificationParams,
  linkInWorkspace,
  notificationKindProblems,
  notificationLink,
  notificationNote,
  notificationText,
} from "../index.ts";

const ACTOR = "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0c10";
/** Without the marks that keep a name's own direction. */
const plain = (text: string) => text.replaceAll(/[\u2068\u2069]/g, "");

const says = (
  kind: NotificationKind | undefined,
  params: NotificationParams,
  locale: "en" | "ar" = "en",
  names?: Parameters<typeof notificationText>[3],
) =>
  notificationText(
    kind,
    { params: params as Record<string, string>, actorId: ACTOR },
    locale,
    names,
  );

const kindOf = (
  line: NotificationKind["line"],
  form?: NotificationKind["form"],
): NotificationKind => ({ line, to: () => "", ...(form ? { form } : {}) });

const shared = kindOf({
  en: "{{actor}} shared “{{title}}”",
  ar: "شارك {{actor}} «{{title}}»",
});

describe("a notification's line", () => {
  it("sets each value apart, so it keeps its own direction", () => {
    expect(says(shared, { title: "خطة" }, "en", { actor: "Zainab" })).toBe(
      "\u2068Zainab\u2069 shared “\u2068خطة\u2069”",
    );
  });

  it("leaves a value that looks like markup or a place as it is", () => {
    const title = "<b>{{actor}}</b> &amp; $t(app.title)";
    expect(plain(says(shared, { title }))).toBe(`A member shared “${title}”`);
  });

  it("takes the plural form of a number, with Latin digits", () => {
    const tasks = kindOf({
      en: { one: "{{count}} task", other: "{{count}} tasks" },
      ar: {
        two: "مهمتان",
        few: "{{count}} مهام",
        other: "{{count}} مهمة",
      },
    });
    expect(says(tasks, { count: 1 })).toBe("1 task");
    expect(says(tasks, { count: 1200 })).toBe("1200 tasks");
    expect(says(tasks, { count: 2 }, "ar")).toBe("مهمتان");
    expect(says(tasks, { count: 7 }, "ar")).toBe("7 مهام");
    expect(says(tasks, { count: 11 }, "ar")).toBe("11 مهمة");
  });

  it("takes `other` for a form it does not have", () => {
    const ended = kindOf(
      { en: { done: "Done", other: "Ended" }, ar: "انتهى" },
      ({ state }) => String(state),
    );
    expect(says(ended, { state: "done" })).toBe("Done");
    for (const state of ["archived", "constructor"]) {
      expect(says(ended, { state })).toBe("Ended");
    }
  });

  it("calls who caused it a member without a name, and MediaApp when nobody did", () => {
    expect(plain(says(shared, { title: "Plan" }))).toBe(
      "A member shared “Plan”",
    );
    expect(plain(says(shared, { title: "Plan" }, "ar"))).toBe(
      "شارك عضو «Plan»",
    );
    expect(
      plain(
        notificationText(
          shared,
          { params: { title: "Plan" }, actorId: null },
          "en",
          { actor: "Zainab" },
        ),
      ),
    ).toBe("MediaApp shared “Plan”");
  });
});

describe("a notification that has no line", () => {
  const broken = [
    undefined,
    // A value it needs is not there, or is not text or a number.
    shared,
    kindOf({ en: "{{list}}", ar: "{{list}}" }),
    kindOf({ en: { other: "Moved" }, ar: { other: "نُقل" } }, () => {
      throw new Error("no state");
    }),
  ];

  it("names the item, else the place, in both languages", () => {
    for (const kind of broken) {
      const params = { item: "Plan", list: ["a"] };
      const names = { place: "Sport" };
      expect(plain(says(kind, params, "en", names))).toBe(
        "There is news about “Plan”",
      );
      expect(plain(says(kind, params, "ar", names))).toBe(
        "هناك جديد عن «Plan»",
      );
      expect(plain(says(kind, {}, "en", names))).toBe("There is news in Sport");
      expect(plain(says(kind, {}, "ar", names))).toBe("هناك جديد في Sport");
      expect(says(kind, {})).toBe("You have a notification");
      expect(says(kind, {}, "ar")).toBe("لديك إشعار");
    }
  });
});

describe("a notification's link", () => {
  const link = (to: NotificationKind["to"]) =>
    notificationLink({ ...shared, to }, { target: null });

  it("stays within the app", () => {
    expect(link(() => "/notes/list")).toBe("/notes/list");
    for (const path of ["", "//elsewhere.example", "/\\x", "https://x.test"]) {
      expect(link(() => path)).toBeNull();
    }
    expect(
      link(() => {
        throw new Error("no id");
      }),
    ).toBeNull();
    expect(notificationLink(undefined, { target: null })).toBeNull();
  });

  it("names the workspace in the address of a module's page only", () => {
    expect(linkInWorkspace("/notes", "notes", 2)).toBe("/w/2/notes");
    expect(linkInWorkspace("/notes/1?a=b", "notes", 2)).toBe(
      "/w/2/notes/1?a=b",
    );
    expect(linkInWorkspace("/w/1/notes/1", "notes", 2)).toBe("/w/2/notes/1");
    expect(linkInWorkspace("/notesbook", "notes", 2)).toBe("/notesbook");
    expect(linkInWorkspace("/items/1", "notes", 2)).toBe("/items/1");
  });
});

describe("a notification's note", () => {
  it("is what was written, whatever it holds", () => {
    const note = '<img src=x onerror="a()">\n&amp; «النص» \u202Eabc {{item}}';
    expect(notificationNote({ moduleId: "core", params: { note } })).toBe(note);
    expect(notificationNote({ moduleId: "core", params: {} })).toBeNull();
    expect(
      notificationNote({ moduleId: "notes", params: { note } }),
    ).toBeNull();
  });
});

describe("core's kinds", () => {
  it("are complete, with the same forms and values in both languages", () => {
    for (const kind of Object.values(CORE_NOTIFICATION_KINDS)) {
      expect(notificationKindProblems(kind)).toEqual([]);
      const [en, ar] = LOCALES.map((locale) => {
        const line = (kind as NotificationKind).line[locale];
        return Object.fromEntries(
          Object.entries(typeof line === "string" ? { other: line } : line).map(
            ([form, text]) => [form, text.match(/\{\{\w+\}\}/g)?.sort()],
          ),
        );
      });
      expect(ar).toEqual(en);
    }
  });
});
