// The signed-in person's profile (#50): their name, and the language and
// colour scheme that follow them from device to device. They live on Better
// Auth's user row, so they arrive with the session.
import {
  COLOR_SCHEMES,
  LOCALES,
  type Profile,
  personName,
} from "@mediaapp/shared";
import { CoreError } from "../errors.ts";
import type { Auth } from "./auth.ts";

/** What can change: each field only when it is given. */
export interface ProfileChanges {
  name?: string | undefined;
  locale?: Profile["locale"] | undefined;
  colorScheme?: Profile["colorScheme"] | undefined;
}

/** One of `allowed`, or null for anything else, such as a value from before. */
function oneOf<T extends string>(
  allowed: readonly T[],
  value: unknown,
): T | null {
  return allowed.find((option) => option === value) ?? null;
}

function profileOf(user: Record<string, unknown>): Profile {
  return {
    name: String(user["name"]),
    email: String(user["email"]),
    locale: oneOf(LOCALES, user["locale"]),
    colorScheme: oneOf(COLOR_SCHEMES, user["colorScheme"]),
  };
}

/** The profile of a user who exists: the caller has their session. */
export async function readProfile(
  auth: Auth,
  userId: string,
): Promise<Profile> {
  const context = await auth.$context;
  const user = await context.internalAdapter.findUserById(userId);
  if (!user) throw new CoreError("error.auth.unauthenticated", 401);
  return profileOf(user);
}

/**
 * Changes the given fields and answers with the profile as saved. A name is
 * trimmed and must be 1 to 100 characters. Better Auth refreshes the user's
 * cached sessions, so the next session read carries the change.
 */
export async function updateProfile(
  auth: Auth,
  userId: string,
  changes: ProfileChanges,
): Promise<Profile> {
  const update: Record<string, string> = {};
  if (changes.name !== undefined) {
    const name = personName.safeParse(changes.name);
    if (!name.success) throw new CoreError("error.account.name_invalid", 400);
    update["name"] = name.data;
  }
  if (changes.locale) update["locale"] = changes.locale;
  if (changes.colorScheme) update["colorScheme"] = changes.colorScheme;
  if (Object.keys(update).length === 0) return readProfile(auth, userId);

  const context = await auth.$context;
  const user = await context.internalAdapter.updateUser(userId, update);
  if (!user) throw new CoreError("error.auth.unauthenticated", 401);
  return profileOf(user);
}
