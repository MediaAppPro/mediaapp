// The time zone of the device the app runs on, as the browser names it.
import { timeZone } from "@mediaapp/shared";
import { dateTimeFormat } from "@mediaapp/ui";

/**
 * The browser's IANA time zone, or undefined when it names none or a name
 * the shared schema would refuse, so a request never fails because of it.
 */
export function deviceTimeZone(
  resolve: () => string | undefined = () =>
    dateTimeFormat("en").resolvedOptions().timeZone,
): string | undefined {
  let zone: string | undefined;
  try {
    zone = resolve();
  } catch {
    return undefined;
  }
  return timeZone.safeParse(zone).success ? zone : undefined;
}
