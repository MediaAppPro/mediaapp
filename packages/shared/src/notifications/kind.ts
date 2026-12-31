// What a notification says and where it leads (#202). The inbox in the web
// app and the server's own rendering both call this, with the same
// declarations, so there is one source for a notification's words and link.
import { LOCALES, type Locale } from "../locales.ts";
import type { Notification } from "../schemas/notifications.ts";

/** The parameters a notification, or its target, was sent with. */
export type NotificationParams = Readonly<Record<string, unknown>>;

/**
 * A line in one language, with `{{name}}` where the notification's parameter
 * `name` goes, and `{{actor}}` for who caused it. One that takes several
 * forms lists them by name; `other` is for when none of them fits.
 */
export type NotificationLine =
  string | Readonly<Record<string, string> & { other: string }>;

/** What one notification type says, and where it leads. */
export interface NotificationKind {
  /** The line, as plain text. */
  line: Readonly<Record<Locale, NotificationLine>>;
  /**
   * Which form of the line a notification takes. Without it, or when it
   * gives none, a number in `count` chooses the plural form (`one`, `two`,
   * `few`, ...), as `Intl.PluralRules` names them.
   */
  form?: (params: NotificationParams) => string | undefined;
  /**
   * The app path it opens, such as `/projects/tasks/${String(taskId)}`, or
   * "" for none. Given the target's parameters and route key; a notification
   * sent without a target gives empty parameters and no route.
   */
  to: (params: NotificationParams, route?: string) => string;
}

/** The types of one module, or of core, by type: `task_assigned`. */
export type NotificationKinds = Readonly<Record<string, NotificationKind>>;

const isText = (value: unknown): value is string =>
  typeof value === "string" && value.trim() !== "";

/** A place for a value in a line: `{{item}}`, with nothing around the name. */
const PLACE = /\{\{(\w+)\}\}/g;

/** What is wrong with a declared kind, or an empty list. */
export function notificationKindProblems(kind: unknown): string[] {
  if (typeof kind !== "object" || kind === null) {
    return ["has no line and no link"];
  }
  const { line, form, to } = kind as Record<string, unknown>;
  const problems: string[] = [];
  for (const locale of LOCALES) {
    const one = (line as Record<string, unknown> | null | undefined)?.[locale];
    const complete =
      typeof one === "object" && one !== null
        ? Object.hasOwn(one, "other") && Object.values(one).every(isText)
        : isText(one);
    if (!complete) problems.push(`has no line in "${locale}"`);
    // One written another way would be shown as it stands.
    else if (
      (typeof one === "string" ? [one] : Object.values(one as object)).some(
        (text: string) => /\{\{|\}\}/.test(text.replaceAll(PLACE, "")),
      )
    ) {
      problems.push(`has a place that is not like {{name}} in "${locale}"`);
    }
  }
  if (form !== undefined && typeof form !== "function") {
    problems.push("must give form as a function");
  }
  if (typeof to !== "function") problems.push("has no link");
  return problems;
}

/**
 * Text someone wrote, set apart from the sentence around it, so that an
 * Arabic title in an English line, or the other way round, keeps its own
 * direction and does not reorder the words next to it.
 */
const isolate = (text: string) => `\u2068${text}\u2069`;

/** Puts the values in their places; undefined when one is missing. */
function fill(
  template: string,
  values: Readonly<Record<string, unknown>>,
): string | undefined {
  let missing = false;
  // In one pass, so a value that looks like a place is left as it is.
  const filled = template.replaceAll(PLACE, (_, name: string) => {
    const value = Object.hasOwn(values, name) ? values[name] : undefined;
    if (typeof value === "string") return isolate(value);
    // Latin digits in every language.
    if (typeof value === "number") return String(value);
    missing = true;
    return "";
  });
  return missing ? undefined : filled;
}

/** The kind's own line, or undefined when it cannot be made. */
function lineOf(
  { line, form }: NotificationKind,
  params: NotificationParams,
  locale: Locale,
  actor: string,
): string | undefined {
  try {
    const lines = line[locale];
    let template: string | undefined;
    if (typeof lines === "string") template = lines;
    else {
      const { count } = params;
      const name =
        form?.(params) ??
        (typeof count === "number"
          ? new Intl.PluralRules(locale).select(count)
          : "other");
      template = Object.hasOwn(lines, name) ? lines[name] : lines.other;
    }
    return template && fill(template, { ...params, actor });
  } catch {
    // A module's own function did not take these parameters.
    return undefined;
  }
}

/** The words around a name that core gives, in both languages. */
const WORDS: Readonly<
  Record<
    Locale,
    Record<"system" | "member" | "item" | "place" | "nothing", string>
  >
> = {
  en: {
    system: "MediaApp",
    member: "A member",
    item: "There is news about “{{name}}”",
    place: "There is news in {{name}}",
    nothing: "You have a notification",
  },
  ar: {
    system: "MediaApp",
    member: "عضو",
    item: "هناك جديد عن «{{name}}»",
    place: "هناك جديد في {{name}}",
    nothing: "لديك إشعار",
  },
};

/** The names a line needs that the notification does not carry. */
export interface NotificationNames {
  /**
   * The name of the member who caused it. Without one, they are "a member":
   * they have left the organization, or the names could not be read.
   */
  actor?: string | undefined;
  /** The workspace it is about, or else the organization. */
  place?: string | null | undefined;
}

/**
 * The line of a notification, as plain text. Without a `kind` (its module is
 * off, or not known here), or when a value the line needs is missing, a line
 * that names the item in `params.item`, or else the place. A key or a code is
 * never shown.
 */
export function notificationText(
  kind: NotificationKind | undefined,
  { params, actorId }: Pick<Notification, "params" | "actorId">,
  locale: Locale,
  { actor, place }: NotificationNames = {},
): string {
  const words = WORDS[locale];
  const who = actorId === null ? words.system : actor || words.member;
  const line = kind && lineOf(kind, params, locale, who);
  if (line) return line;
  const { item } = params;
  if (isText(item)) return fill(words.item, { name: item }) ?? words.nothing;
  if (isText(place)) return fill(words.place, { name: place }) ?? words.nothing;
  return words.nothing;
}

/**
 * The app path a notification opens, or null. A path that is not the app's
 * own (another site, `//host`) is not followed, and neither is a link the
 * module could not build from what was sent.
 */
export function notificationLink(
  kind: NotificationKind | undefined,
  { target }: Pick<Notification, "target">,
): string | null {
  if (!kind) return null;
  let path: unknown;
  try {
    path = kind.to(target?.params ?? {}, target?.route);
  } catch {
    return null;
  }
  if (typeof path !== "string" || !/^\/(?![/\\])/.test(path)) return null;
  return path;
}

/**
 * `link` in the workspace `number`: a page of the module `moduleId` (`/<id>`
 * or under it) carries the number in its address, `/w/2/...`. Any other
 * page is the organization's and stays as it is.
 */
export function linkInWorkspace(
  link: string,
  moduleId: string,
  number: number,
): string {
  if (/^\/w\/\d{1,10}(?:\/|$)/.test(link)) {
    return link.replace(/^\/w\/\d+/, `/w/${number}`);
  }
  const page = `/${moduleId}`;
  const rest = link.slice(page.length);
  return link.startsWith(page) && (rest === "" || /^[/?#]/.test(rest))
    ? `/w/${number}${link}`
    : link;
}

/** The id core's own notifications are sent under. */
export const CORE_SENDER = "core";

/**
 * What the person who caused one of core's own notifications wrote with it:
 * the note of a return, or the reason for an exception or an end. Plain
 * text, exactly as written: whoever puts it in a page or an email escapes
 * it. Apart from the line, which a long title can fill.
 */
export function notificationNote({
  moduleId,
  params: { note },
}: Pick<Notification, "moduleId" | "params">): string | null {
  return moduleId === CORE_SENDER && typeof note === "string" ? note : null;
}
