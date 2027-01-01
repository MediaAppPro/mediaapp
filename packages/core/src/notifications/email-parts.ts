// What an email about one notification and a summary have in common.
import { ORGANIZATION_PARAM } from "@mediaapp/shared";
import { and, eq } from "drizzle-orm";
import type { Transaction } from "../db/client.ts";
import { membership, organization } from "../db/schema.ts";
import type { Recipient } from "./inbox.ts";

/** The page of a person's own notification settings in the web app. */
export const SETTINGS_PATH = "/account/notifications";

/**
 * The absolute link to a page of the app. It names the organization:
 * whoever opens it may be working in another of theirs.
 */
export function organizationLink(
  publicUrl: string,
  path: string,
  orgId: string,
): string {
  const url = new URL(path, publicUrl);
  url.searchParams.set(ORGANIZATION_PARAM, orgId);
  return url.href;
}

/** The recipient's organization, or undefined once they have left it. */
export async function memberIn(
  tx: Transaction,
  { orgId, userId }: Recipient,
): Promise<{ organizationName: string } | undefined> {
  const [member] = await tx
    .select({ organizationName: organization.name })
    .from(membership)
    .innerJoin(organization, eq(organization.orgId, membership.orgId))
    .where(and(eq(membership.orgId, orgId), eq(membership.userId, userId)));
  return member;
}
