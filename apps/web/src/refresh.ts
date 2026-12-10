import { createContext } from "react";

/**
 * Reads the session again and rebuilds the app from it, after something
 * that changes what the app shows, such as turning a module on or off.
 * Null where there is no session, as on the preview.
 */
export const SessionRefresh = createContext<(() => Promise<void>) | null>(null);
