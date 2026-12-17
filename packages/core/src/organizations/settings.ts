// The organization's time zone and default language (#105, "Organization
// settings"). Changes to them are not written to the access history, which
// records access changes only.
import {
  LOCALES,
  type Locale,
  type OrganizationSettings,
  TIME_ZONE_MAX,
} from "@mediaapp/shared";
import { eq } from "drizzle-orm";
import {
  type Database,
  type Transaction,
  withOrgContext,
} from "../db/client.ts";
import { organization } from "../db/schema.ts";
import { CoreError } from "../errors.ts";

/** Every segment of an IANA name starts with a capital: `America/Port-au-Prince`. */
const IANA_NAME = /^[A-Z][\w+-]*(?:\/[A-Z][\w+-]*)*$/;

let zones: ReadonlySet<string> | undefined;

/** The runtime's time zones, and `UTC`, which not every runtime lists. */
function knownZones(): ReadonlySet<string> {
  zones ??= new Set([...Intl.supportedValuesOf("timeZone"), "UTC"]);
  return zones;
}

/**
 * Whether `name` is a time zone the runtime knows: one it lists, or another
 * IANA name of a zone it knows. Bun and Node.js list different names for
 * some zones (`Asia/Kolkata` or `Asia/Calcutta`, `Europe/Kyiv` or
 * `Europe/Kiev`), so either name is accepted on both, whichever one a
 * browser offers. Offsets such as `+03:00`, and a name that differs from
 * the zone's own only in case, are refused.
 */
export function isTimeZone(name: string): boolean {
  if (name.length > TIME_ZONE_MAX) return false;
  const known = knownZones();
  if (known.has(name)) return true;
  if (!IANA_NAME.test(name)) return false;
  let resolved: string;
  try {
    // It only resolves the name; nothing is formatted, so no digits.
    // eslint-disable-next-line no-restricted-syntax
    resolved = new Intl.DateTimeFormat("en-US", {
      timeZone: name,
    }).resolvedOptions().timeZone;
  } catch {
    return false;
  }
  // Bun keeps an alias as it is; Node.js answers with the name it lists.
  if (resolved === name) return true;
  return resolved.toLowerCase() !== name.toLowerCase() && known.has(resolved);
}

const SETTINGS = {
  timeZone: organization.timeZone,
  defaultLanguage: organization.defaultLanguage,
};

/** The organization's settings, read inside `tx`. */
async function settingsIn(
  tx: Transaction,
  orgId: string,
): Promise<OrganizationSettings> {
  const [row] = await tx
    .select(SETTINGS)
    .from(organization)
    .where(eq(organization.orgId, orgId));
  if (!row) throw new CoreError("error.organization.not_found", 404);
  return row;
}

/** The organization's time zone and default language. */
export function readOrganizationSettings(
  db: Database,
  orgId: string,
): Promise<OrganizationSettings> {
  return withOrgContext(db, orgId, (tx) => settingsIn(tx, orgId));
}

/**
 * Changes the fields that are given. The caller checks that the person is
 * an owner or an admin. An unknown time zone is refused with
 * `error.organization.time_zone_invalid`, a language that is not `en` or
 * `ar` with `error.organization.language_invalid`.
 */
export async function updateOrganizationSettings(
  db: Database,
  orgId: string,
  changes: {
    timeZone?: string | undefined;
    defaultLanguage?: Locale | undefined;
  },
): Promise<OrganizationSettings> {
  const { timeZone, defaultLanguage } = changes;
  if (timeZone !== undefined && !isTimeZone(timeZone)) {
    throw new CoreError("error.organization.time_zone_invalid", 400);
  }
  if (defaultLanguage !== undefined && !LOCALES.includes(defaultLanguage)) {
    throw new CoreError("error.organization.language_invalid", 400);
  }
  const update: Partial<OrganizationSettings> = {};
  if (timeZone !== undefined) update.timeZone = timeZone;
  if (defaultLanguage !== undefined) update.defaultLanguage = defaultLanguage;
  return withOrgContext(db, orgId, async (tx) => {
    if (Object.keys(update).length === 0) return settingsIn(tx, orgId);
    const [row] = await tx
      .update(organization)
      .set(update)
      .where(eq(organization.orgId, orgId))
      .returning(SETTINGS);
    if (!row) throw new CoreError("error.organization.not_found", 404);
    return row;
  });
}

/**
 * The language to render for someone on the server: their own `chosen` one
 * (`auth.user.locale`) when it is a language the app ships, otherwise the
 * organization's default language. Read inside `tx`, which is scoped to
 * `orgId`.
 */
export async function languageFor(
  tx: Transaction,
  orgId: string,
  chosen: unknown,
): Promise<Locale> {
  const own = LOCALES.find((locale) => locale === chosen);
  if (own) return own;
  return (await settingsIn(tx, orgId)).defaultLanguage;
}

/** `languageFor` in a transaction of its own. */
export function renderLanguage(
  db: Database,
  orgId: string,
  chosen: unknown,
): Promise<Locale> {
  const own = LOCALES.find((locale) => locale === chosen);
  if (own) return Promise.resolve(own);
  return withOrgContext(db, orgId, (tx) => languageFor(tx, orgId, chosen));
}
