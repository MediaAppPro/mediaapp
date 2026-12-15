// Building blocks every request and response schema uses. Define a field
// here once instead of repeating its rules in each schema.
import * as z from "zod";

/**
 * A UUID, the type of every id. Lower-cased after it is checked, so an id
 * sent in upper case is compared, cached and deleted in the one form
 * PostgreSQL returns.
 */
export const id = z.uuid().toLowerCase();

/** A moment in time: an ISO 8601 string in UTC, ending in `Z`. */
export const timestamp = z.iso.datetime();

/** The longest address SMTP allows. */
const EMAIL_MAX = 254;

/**
 * An email address, trimmed and lower-cased before it is checked, so
 * `" Ana@Example.com"` arrives as `"ana@example.com"`.
 */
export const email = z
  .string()
  .max(EMAIL_MAX)
  .trim()
  .toLowerCase()
  .pipe(z.email());

/** A DNS label's limit, so a slug can become a subdomain. */
const SLUG_MAX = 63;

/** Lower-case letters, digits and single hyphens, such as `news-desk`. */
export const slug = z
  .string()
  .max(SLUG_MAX)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);

/** A name people read, such as an organization's. */
export const displayName = z.string().trim().min(1).max(200);

/** The longest name a person can have. */
const PERSON_NAME_MAX = 100;

/** A person's name, as others see it: trimmed, 1 to 100 characters. */
export const personName = z.string().trim().min(1).max(PERSON_NAME_MAX);

/** A password as Better Auth accepts it. */
export const password = z.string().min(8).max(128);

/** A one-time secret from a link or the log, such as an invitation token. */
export const secret = z.string().min(1).max(128);

/** The roles a member can have in an organization. */
export const ROLES = ["owner", "admin", "member"] as const;
export type Role = (typeof ROLES)[number];
export const role = z.enum(ROLES);
