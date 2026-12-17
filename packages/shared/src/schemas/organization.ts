// The organization's own settings (#105, "Organization settings"): its time
// zone and its default language. Every member reads them; owners and admins
// change them.
import * as z from "zod";
import { locale } from "./profile.ts";
import { defineRoutes } from "./routes.ts";

/** The longest time zone name kept; IANA names are at most 30 characters. */
export const TIME_ZONE_MAX = 64;

/**
 * An IANA time zone name, such as `Asia/Riyadh` or `UTC`. The server checks
 * it against its runtime's list and refuses an unknown one with
 * `error.organization.time_zone_invalid`.
 */
export const timeZone = z.string().min(1).max(TIME_ZONE_MAX);

export const organizationSettings = z.object({
  timeZone: z.string(),
  /** The language of anyone who has not chosen one in their profile. */
  defaultLanguage: locale,
});
export type OrganizationSettings = z.infer<typeof organizationSettings>;

export const organizationSettingsRoutes = defineRoutes({
  getOrganizationSettings: {
    method: "GET",
    url: "/api/organizations/current/settings",
    schema: {
      response: { 200: organizationSettings },
    },
  },

  // Each field is changed only when it is sent.
  updateOrganizationSettings: {
    method: "PATCH",
    url: "/api/organizations/current/settings",
    schema: {
      body: z.strictObject({
        timeZone: timeZone.optional(),
        defaultLanguage: locale.optional(),
      }),
      response: { 200: organizationSettings },
    },
  },
});
