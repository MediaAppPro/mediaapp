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
 * what shows the name can show the new one without a reload. Each change is
 * sent once the one before it is answered, so quick choices reach the
 * server in the order they were made and the last one is what it keeps.
 */
export function createSaveProfile(
  api: Api,
  onSaved: (profile: Profile) => void,
): SaveProfile {
  let previous: Promise<unknown> = Promise.resolve();
  return (changes) => {
    const sent = previous.then(() =>
      api(profileRoutes.updateProfile, { body: changes }),
    );
    previous = sent.catch(() => undefined);
    return sent.then((saved) => {
      onSaved(saved);
      return saved;
    });
  };
}
