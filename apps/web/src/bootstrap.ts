import {
  type Bootstrap,
  bootstrapResponse,
  bootstrapRoutes,
} from "@mediaapp/shared";

/**
 * Fetches the bootstrap response: enabled modules and the user's
 * permissions. Resolves to `null` when there is no session or no
 * organization is selected; throws on any other failure.
 */
export async function fetchBootstrap(
  fetcher: typeof fetch = fetch,
): Promise<Bootstrap | null> {
  const response = await fetcher(bootstrapRoutes.getBootstrap.url, {
    credentials: "same-origin",
    headers: { accept: "application/json" },
  });
  if (response.status === 401 || response.status === 409) return null;
  if (!response.ok) {
    throw new Error(`bootstrap request failed with status ${response.status}`);
  }
  return bootstrapResponse.parse(await response.json());
}
