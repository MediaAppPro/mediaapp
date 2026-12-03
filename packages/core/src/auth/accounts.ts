import { CoreError } from "../errors.ts";
import type { Auth } from "./auth.ts";

export interface NewAccount {
  email: string;
  name: string;
  password: string;
}

/**
 * Creates an email-and-password account whose email is already verified.
 * Public sign-up is off, so this is the only way accounts are created: by
 * first-run setup (the person holds the setup token) and by accepting an
 * invitation (the secret reached the person through the inviter).
 */
export async function createVerifiedAccount(
  auth: Auth,
  { email, name, password }: NewAccount,
): Promise<string> {
  const context = await auth.$context;
  const { minPasswordLength, maxPasswordLength } = context.password.config;
  if (
    password.length < minPasswordLength ||
    password.length > maxPasswordLength
  ) {
    throw new CoreError("error.account.password_invalid", 400, {
      min: minPasswordLength,
      max: maxPasswordLength,
    });
  }
  if (!name.trim()) throw new CoreError("error.account.name_invalid", 400);

  const address = email.trim().toLowerCase();
  if (await context.internalAdapter.findUserByEmail(address)) {
    throw new CoreError("error.account.email_taken", 409);
  }
  const user = await context.internalAdapter.createUser(
    { email: address, name: name.trim(), emailVerified: true },
    { method: "admin" },
  );
  await context.internalAdapter.linkAccount({
    userId: user.id,
    providerId: "credential",
    accountId: user.id,
    password: await context.password.hash(password),
  });
  return user.id;
}

/** Deletes an account created by a step that then failed. */
export async function deleteAccount(auth: Auth, userId: string): Promise<void> {
  const context = await auth.$context;
  await context.internalAdapter.deleteUser(userId);
}

/** Sets the organization a session works in. Only core calls this. */
export async function setActiveOrganization(
  auth: Auth,
  sessionToken: string,
  orgId: string | null,
): Promise<void> {
  const context = await auth.$context;
  await context.internalAdapter.updateSession(sessionToken, {
    activeOrgId: orgId,
  });
}
