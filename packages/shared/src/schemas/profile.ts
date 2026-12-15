// The signed-in person's profile: their name, and the language and colour
// scheme that follow them from device to device (#50).
import * as z from "zod";
import { LOCALES } from "../locales.ts";
import { personName } from "./common.ts";
import { defineRoutes } from "./routes.ts";

/** Follow the device's setting, or one scheme chosen for the account. */
export const COLOR_SCHEMES = ["system", "light", "dark"] as const;
export type ColorScheme = (typeof COLOR_SCHEMES)[number];
export const colorScheme = z.enum(COLOR_SCHEMES);

/** A language every user-facing string ships in. */
export const locale = z.enum(LOCALES);

/**
 * The profile. A language or colour scheme the person has never chosen is
 * `null`: the device's choice, or the browser's languages, apply.
 */
export const profile = z.object({
  name: z.string(),
  email: z.string(),
  locale: locale.nullable(),
  colorScheme: colorScheme.nullable(),
});
export type Profile = z.infer<typeof profile>;

export const profileRoutes = defineRoutes({
  getProfile: {
    method: "GET",
    url: "/api/profile",
    schema: {
      response: { 200: profile },
    },
  },

  // Each field is changed only when it is sent. The email address is not
  // changed here.
  updateProfile: {
    method: "PATCH",
    url: "/api/profile",
    schema: {
      body: z.strictObject({
        name: personName.optional(),
        locale: locale.optional(),
        colorScheme: colorScheme.optional(),
      }),
      response: { 200: profile },
    },
  },
});
