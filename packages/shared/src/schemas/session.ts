// The session: who is signed in, signing in and signing out. Better Auth
// serves these routes under /api/auth; the schemas say what the web app
// sends and what it reads from the answers.
import * as z from "zod";
import { email, id } from "./common.ts";
import { colorScheme, locale } from "./profile.ts";
import { defineRoutes } from "./routes.ts";

/**
 * A password as typed to sign in. Only its length is bounded: the rules for
 * a new password do not apply to one that already exists.
 */
const currentPassword = z.string().min(1).max(128);

/**
 * The person a session belongs to, with the language and colour scheme of
 * their profile, which the web app applies after signing in. Those two are
 * absent from a session cached before the profile held them, and a value
 * this version does not know reads as not chosen.
 */
const sessionUser = z.object({
  id,
  name: z.string(),
  email: z.string(),
  locale: locale.nullish().catch(null),
  colorScheme: colorScheme.nullish().catch(null),
});
export type SessionUser = z.infer<typeof sessionUser>;

export const sessionRoutes = defineRoutes({
  currentSession: {
    method: "GET",
    url: "/api/auth/get-session",
    schema: {
      // `null` when nobody is signed in.
      response: { 200: z.object({ user: sessionUser }).nullable() },
    },
  },

  signIn: {
    method: "POST",
    url: "/api/auth/sign-in/email",
    schema: {
      body: z.strictObject({ email, password: currentPassword }),
      response: { 200: z.object({ user: sessionUser }) },
    },
  },

  signOut: {
    method: "POST",
    url: "/api/auth/sign-out",
    schema: {
      response: { 200: z.object({ success: z.boolean() }) },
    },
  },
});
