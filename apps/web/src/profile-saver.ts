import { type Profile, type RouteBody, profileRoutes } from "@mediaapp/shared";
import { createContext } from "react";
import type { Api } from "./api.ts";

/** What a change to the profile sends: only the fields that change. */
export type ProfileChanges = RouteBody<typeof profileRoutes.updateProfile>;

/** Saves changes to the profile and answers with the profile as saved. */
export type SaveProfile = (changes: ProfileChanges) => Promise<Profile>;

/**
 * Saves to the signed-in person's profile (#50). Null where nobody is
 * signed in: on the pages before the app, and on the preview.
 */
export const ProfileSaver = createContext<SaveProfile | null>(null);

/**
 * Saves through the API, then hands the saved profile to `onSaved`, so that
 * what shows the name can show the new one without a reload.
 */
export function createSaveProfile(
  api: Api,
  onSaved: (profile: Profile) => void,
): SaveProfile {
  return async (changes) => {
    const saved = await api(profileRoutes.updateProfile, { body: changes });
    onSaved(saved);
    return saved;
  };
}
