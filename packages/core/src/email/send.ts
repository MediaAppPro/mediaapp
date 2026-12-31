// The sending job (#104). The change that wants an email writes a delivery
// row and a `core.email-send` job to the outbox in its own transaction. The
// job sends with no transaction open, and a second short transaction records
// how it went. What the email needs and nobody else may read, such as an
// invitation token or what a notification is about, travels in the job
// sealed, never in plain text.
import { randomUUID } from "node:crypto";
import type { ErrorCode, Locale } from "@mediaapp/shared";
import { and, eq, sql } from "drizzle-orm";
import {
  type Database,
  type Transaction,
  withOrgContext,
} from "../db/client.ts";
import { emailDelivery } from "../db/schema.ts";
import type { ModuleLogger } from "../modules/manifest.ts";
import { type QueuedJob, writeJobs } from "../modules/outbox.ts";
import { seal, unseal } from "../seal.ts";
import { isPlainAddress } from "./config.ts";
import type { EmailService } from "./test-email.ts";
import { EmailError } from "./transport.ts";

/** Core's job that sends one queued email. */
export const EMAIL_SEND_JOB = "core.email-send";

/**
 * Sends tried before a temporary failure becomes final. With the first
 * retry after 30 seconds, each wait twice the last, the last attempt comes
 * about four hours after the first.
 */
export const EMAIL_ATTEMPTS = 10;
export const EMAIL_FIRST_RETRY_MS = 30_000;

/**
 * How long one run holds a delivery while it sends: well past the SMTP
 * transport's own timeouts. Another run of the same job waits for it.
 */
const SENDING_LEASE_SECONDS = 300;

/** The key secrets in queued jobs are sealed with. */
const OUTBOX_SECRETS = "mediaapp:outbox-secrets";

/** A sealed secret opens only for its organization, job and delivery. */
const sealedFor = (orgId: string, deliveryId: string) => [
  orgId,
  EMAIL_SEND_JOB,
  deliveryId,
];

/** What an email says, rendered in the recipient's language. */
export interface EmailContent {
  subject: string;
  text: string;
  html?: string;
}

/**
 * Thrown by a kind's `render` when the email is no longer wanted, such as an
 * invitation revoked before its job ran. Nothing is sent, no later attempt
 * is made, and the delivery is recorded as failed with `code`.
 */
export class EmailCancelled extends Error {
  override name = "EmailCancelled";
  readonly code: ErrorCode;

  constructor(code: ErrorCode) {
    super(code);
    this.code = code;
  }
}

/** A kind of email core sends, such as an invitation. */
export interface EmailKind {
  /**
   * Renders the email, with no transaction open. It may read what it needs
   * in a short transaction of its own, and throws `EmailCancelled` when the
   * email should no longer be sent.
   */
  render(input: {
    orgId: string;
    locale: Locale;
    /** What the email is about, such as an invitation's id. */
    ref?: string;
    /**
     * What was queued sealed with it, such as an invitation token or what a
     * notification is about.
     */
    secret?: string;
  }): EmailContent | Promise<EmailContent>;
}

/** The kinds of email, by type. */
export type EmailKinds = Readonly<Record<string, EmailKind>>;

/** What `core.email-send` carries. Never a recipient, a link or a body. */
export interface EmailSendData {
  deliveryId: string;
  type: string;
  locale: Locale;
  ref?: string;
  /** The secret, sealed for this organization, job and delivery. */
  sealed?: string;
}

export interface EmailToQueue {
  /**
   * The delivery's id. Given one that is queued already, nothing more is
   * queued. Defaults to a new one.
   */
  id?: string;
  orgId: string;
  type: string;
  /** One plain address. */
  to: string;
  locale: Locale;
  ref?: string;
  secret?: string;
}

/**
 * Writes a delivery row and its `core.email-send` job to the outbox in `tx`,
 * which must be in the organization. Returns the delivery id. Throws, as a
 * programming error, for anything but one plain address.
 */
export async function queueEmail(
  tx: Transaction,
  encryptionKey: Buffer,
  email: EmailToQueue,
): Promise<string> {
  const id = email.id ?? randomUUID();
  await queueEmails(tx, encryptionKey, [{ ...email, id }]);
  return id;
}

/** How many emails one statement writes. */
const EMAILS_AT_ONCE = 1_000;

/**
 * `queueEmail` for several, in few statements. Returns the ids of those it
 * queued: all but the ones that were queued before.
 */
export async function queueEmails(
  tx: Transaction,
  encryptionKey: Buffer,
  emails: readonly EmailToQueue[],
): Promise<string[]> {
  if (!emails.every(({ to }) => isPlainAddress(to))) {
    throw new Error("queueEmail sends to one plain address only");
  }
  const queued: string[] = [];
  for (let from = 0; from < emails.length; from += EMAILS_AT_ONCE) {
    const batch = new Map(
      emails
        .slice(from, from + EMAILS_AT_ONCE)
        .map((email) => [email.id ?? randomUUID(), email]),
    );
    const written = await tx
      .insert(emailDelivery)
      .values(
        [...batch].map(([id, { orgId, type, to }]) => ({
          id,
          orgId,
          type,
          recipient: to,
        })),
      )
      .onConflictDoNothing()
      .returning({ id: emailDelivery.id });
    const fresh = new Set(written.map(({ id }) => id));
    await writeJobs(
      tx,
      [...batch]
        .filter(([id]) => fresh.has(id))
        .map(([id, email]) => sendingJob(encryptionKey, id, email)),
    );
    queued.push(...fresh);
  }
  return queued;
}

/** The `core.email-send` job of one delivery. */
function sendingJob(
  encryptionKey: Buffer,
  deliveryId: string,
  email: EmailToQueue,
): QueuedJob {
  const data: EmailSendData = {
    deliveryId,
    type: email.type,
    locale: email.locale,
    ...(email.ref !== undefined ? { ref: email.ref } : {}),
    ...(email.secret !== undefined
      ? {
          sealed: seal(
            encryptionKey,
            OUTBOX_SECRETS,
            sealedFor(email.orgId, deliveryId),
            email.secret,
          ),
        }
      : {}),
  };
  return {
    id: deliveryId,
    orgId: email.orgId,
    name: EMAIL_SEND_JOB,
    data,
    queuedAt: new Date().toISOString(),
    resumed: false,
    progress: null,
  };
}

/**
 * Thrown while another run of the same job is sending, so the queue tries
 * again later instead of sending twice.
 */
export class EmailDeliveryBusy extends Error {
  override name = "EmailDeliveryBusy";
}

export interface EmailJobServices {
  db: Database;
  /** Opens the sealed secret. */
  encryptionKey?: Buffer | undefined;
  /** The install's email. Without a transport, every send fails. */
  email?: EmailService | undefined;
  kinds: EmailKinds;
  log: ModuleLogger;
}

/** What one run did. */
export type EmailSendOutcome = "sent" | "failed" | "skipped";

/** Why a send did not happen. Holds no address and no server reply text. */
interface Failure {
  code: ErrorCode;
  temporary: boolean;
  replyCode?: number;
  reason?: string;
}

const fromEmailError = (error: EmailError): Failure => ({
  code: error.code,
  temporary: error.temporary,
  ...(error.replyCode !== undefined ? { replyCode: error.replyCode } : {}),
  ...(error.reason !== undefined ? { reason: error.reason } : {}),
});

/**
 * Takes the delivery for this run: only while it is queued and no other run
 * holds it. Counts the attempt.
 */
async function claim(
  db: Database,
  orgId: string,
  deliveryId: string,
): Promise<
  | { claimed: true; recipient: string; attempts: number }
  | { claimed: false; status: string | undefined }
> {
  return withOrgContext(db, orgId, async (tx) => {
    const { rows } = await tx.execute<{ recipient: string; attempts: number }>(
      sql`update core.email_deliveries
             set attempts = attempts + 1,
                 sending_until = now() + make_interval(secs => ${SENDING_LEASE_SECONDS})
           where id = ${deliveryId}
             and status = 'queued'
             and (sending_until is null or sending_until <= now())
       returning recipient, attempts`,
    );
    const row = rows[0];
    if (row) return { claimed: true, ...row };
    const [current] = await tx
      .select({ status: emailDelivery.status })
      .from(emailDelivery)
      .where(eq(emailDelivery.id, deliveryId));
    return { claimed: false, status: current?.status };
  });
}

/** Records how a run went, in a short transaction of its own. */
async function record(
  db: Database,
  orgId: string,
  deliveryId: string,
  result: "sent" | "failed" | "retry",
  failed?: Failure,
): Promise<void> {
  const error = {
    errorCode: failed?.code ?? null,
    replyCode: failed?.replyCode ?? null,
  };
  await withOrgContext(db, orgId, (tx) =>
    tx
      .update(emailDelivery)
      .set({
        sendingUntil: null,
        ...error,
        // A run the queue had given up on may still have sent it.
        ...(result === "sent"
          ? { status: "sent", sentAt: sql`now()`, failedAt: null }
          : {}),
        ...(result === "failed"
          ? { status: "failed", failedAt: sql`now()` }
          : {}),
      })
      .where(eq(emailDelivery.id, deliveryId)),
  );
}

/** A send that no later attempt can make happen. */
class Refused extends Error {
  override name = "Refused";
  readonly failure: Failure;

  constructor(code: ErrorCode) {
    super(code);
    this.failure = { code, temporary: false };
  }
}

/**
 * Opens the secret, renders the email and sends it, with no transaction
 * open. Throws `Refused`, an `EmailError` from the transport, or whatever
 * else went wrong.
 */
async function send(
  services: EmailJobServices,
  orgId: string,
  data: EmailSendData,
  recipient: string,
): Promise<void> {
  const { transport, domain } = services.email ?? {};
  if (!transport || !domain) throw new Refused("error.email.not_configured");
  const kind = Object.hasOwn(services.kinds, data.type)
    ? services.kinds[data.type]
    : undefined;
  if (!kind) throw new Refused("error.email.type_unknown");
  let secret: string | undefined;
  if (data.sealed !== undefined) {
    try {
      if (!services.encryptionKey) throw new Error("no encryption key");
      secret = unseal(
        services.encryptionKey,
        OUTBOX_SECRETS,
        sealedFor(orgId, data.deliveryId),
        data.sealed,
      );
    } catch {
      // The encryption key changed since it was queued: no retry can help.
      throw new Refused("error.email.secret_unreadable");
    }
  }
  let content: EmailContent;
  try {
    content = await kind.render({
      orgId,
      locale: data.locale,
      ...(data.ref !== undefined ? { ref: data.ref } : {}),
      ...(secret !== undefined ? { secret } : {}),
    });
  } catch (error) {
    if (error instanceof EmailCancelled) throw new Refused(error.code);
    throw error;
  }
  await transport.send({
    to: recipient,
    ...content,
    messageId: `<${data.deliveryId}@${domain}>`,
    headers: { "Auto-Submitted": "auto-generated" },
  });
}

/**
 * The `core.email-send` job. Does nothing for a delivery already sent or
 * failed, so a job that runs twice sends once. Throws `EmailDeliveryBusy`
 * while another run sends it, and the `EmailError` of a temporary failure
 * until the last attempt, so the queue tries again later. A permanent
 * failure, or a temporary one on the last attempt, marks it failed and
 * returns. Logs the delivery id, the organization, the type, the outcome,
 * the error code and the SMTP reply code; never the recipient, the secret or
 * the message.
 */
export async function sendQueuedEmail(
  services: EmailJobServices,
  job: Pick<QueuedJob, "orgId" | "data">,
  options: {
    /** The queue will not run it again, whatever the row has counted. */
    lastAttempt?: boolean;
  } = {},
): Promise<EmailSendOutcome> {
  const { orgId } = job;
  const data = job.data as EmailSendData;
  const { deliveryId, type } = data;
  const tags = { deliveryId, orgId, type };

  const taken = await claim(services.db, orgId, deliveryId);
  if (!taken.claimed) {
    if (taken.status === "queued") throw new EmailDeliveryBusy(deliveryId);
    return "skipped";
  }

  // What to throw for the queue to try again: only a send that may pass
  // later, or an error no one expected.
  let retryWith: Error | undefined;
  let failed: Failure | undefined;
  try {
    await send(services, orgId, data, taken.recipient);
  } catch (error) {
    if (error instanceof Refused) {
      failed = error.failure;
    } else if (error instanceof EmailError) {
      failed = fromEmailError(error);
      retryWith = error;
    } else {
      // Its message could quote the email, so only its name is kept.
      const reason = error instanceof Error ? error.name : typeof error;
      failed = { code: "error.email.unexpected", temporary: true, reason };
      retryWith = new Error("error.email.unexpected");
    }
  }

  if (!failed) {
    await record(services.db, orgId, deliveryId, "sent");
    services.log.info({ ...tags, outcome: "sent" }, "email sent");
    return "sent";
  }
  const final =
    !failed.temporary ||
    taken.attempts >= EMAIL_ATTEMPTS ||
    options.lastAttempt === true;
  await record(
    services.db,
    orgId,
    deliveryId,
    final ? "failed" : "retry",
    failed,
  );
  services.log.warn(
    {
      ...tags,
      outcome: final ? "failed" : "retrying",
      attempt: taken.attempts,
      code: failed.code,
      ...(failed.replyCode !== undefined
        ? { replyCode: failed.replyCode }
        : {}),
      ...(failed.reason !== undefined ? { reason: failed.reason } : {}),
    },
    final ? "email not delivered" : "email not sent yet; trying again later",
  );
  if (final) return "failed";
  throw retryWith;
}

/**
 * Marks the delivery of a job the queue has given up on as failed, if it is
 * still queued. `sendQueuedEmail` records its own failures; this is for a
 * job that failed without running (it stalled too often), or whose last
 * attempt could not reach the database. Safe to repeat. The last known
 * reason is kept.
 */
export async function failQueuedEmail(
  services: Pick<EmailJobServices, "db" | "log">,
  job: Pick<QueuedJob, "orgId" | "data">,
): Promise<void> {
  const { orgId } = job;
  const { deliveryId, type } = job.data as EmailSendData;
  const failed = await withOrgContext(services.db, orgId, (tx) =>
    tx
      .update(emailDelivery)
      .set({
        status: "failed",
        failedAt: sql`now()`,
        sendingUntil: null,
        errorCode: sql`coalesce(${emailDelivery.errorCode}, ${"error.email.unexpected" satisfies ErrorCode})`,
      })
      .where(
        and(
          eq(emailDelivery.id, deliveryId),
          eq(emailDelivery.status, "queued"),
        ),
      )
      .returning({ code: emailDelivery.errorCode }),
  );
  if (!failed[0]) return;
  services.log.warn(
    { deliveryId, orgId, type, outcome: "failed", code: failed[0].code },
    "email not delivered",
  );
}
