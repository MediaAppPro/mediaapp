import { eq, sql } from "drizzle-orm";
import { hashSecret, newSecret } from "../auth/secret.ts";
import type { Database } from "../db/client.ts";
import { violatedConstraint } from "../db/errors.ts";
import { instance } from "../db/schema.ts";

/**
 * Writes the multi-tenancy flag into the instance row. Fails, and so stops
 * startup, when the flag is off but more than one organization exists.
 */
export async function syncMultiTenant(
  db: Database,
  multiTenant: boolean,
): Promise<void> {
  try {
    await db.update(instance).set({ multiTenant }).where(eq(instance.id, true));
  } catch (error) {
    if (violatedConstraint(error) === "instance_organization_limit") {
      throw new Error(
        "Multi-tenancy is off, but more than one organization exists. Turn it back on to start.",
        { cause: error },
      );
    }
    throw error;
  }
}

/** Whether first-run setup is still open: no organization exists yet. */
export async function isSetupOpen(db: Database): Promise<boolean> {
  const [row] = await db
    .select({ count: instance.organizationCount })
    .from(instance);
  return row?.count === 0;
}

/**
 * Makes a new setup token while no organization exists, replacing any earlier
 * one, and returns it so the server can log it once. Returns `undefined`, and
 * clears any stored token, once setup is done.
 */
export function openSetup(db: Database): Promise<string | undefined> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({ count: instance.organizationCount })
      .from(instance)
      .for("update");
    if (row?.count !== 0) {
      await tx
        .update(instance)
        .set({ setupTokenHash: null })
        .where(eq(instance.id, true));
      return undefined;
    }
    const token = newSecret();
    await tx
      .update(instance)
      .set({ setupTokenHash: hashSecret(token) })
      .where(eq(instance.id, true));
    return token;
  });
}

/** Whether `token` is the current setup token. Does not use it up. */
export async function isSetupToken(
  db: Database,
  token: string,
): Promise<boolean> {
  const [row] = await db
    .select({ id: instance.id })
    .from(instance)
    .where(
      sql`${instance.setupTokenHash} = ${hashSecret(token)} and ${instance.organizationCount} = 0`,
    );
  return row !== undefined;
}
