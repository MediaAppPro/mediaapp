// A link that names the organization it is for (#206), as the links in an
// email do: `/items/<id>?org=<organization id>`. Until the app opens in that
// organization the name stays in the address, so that loading the page again
// finds it; then it is taken out.
import { ORGANIZATION_PARAM } from "@mediaapp/shared";

/** The organization an address names, or null when it names none. */
export function linkedOrganizationOf(address: {
  search: string;
}): string | null {
  return new URLSearchParams(address.search).get(ORGANIZATION_PARAM) || null;
}

/** The same address without the organization; the rest is left as written. */
export function withoutOrganization(address: {
  pathname: string;
  search: string;
  hash: string;
}): string {
  const rest = address.search
    .replace(/^\?/, "")
    .split("&")
    .filter(
      (part) =>
        part !== "" && !new URLSearchParams(part).has(ORGANIZATION_PARAM),
    )
    .join("&");
  return `${address.pathname}${rest ? `?${rest}` : ""}${address.hash}`;
}
