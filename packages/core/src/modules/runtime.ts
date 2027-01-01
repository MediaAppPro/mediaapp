import {
  DelayedError,
  Queue,
  Worker,
  type Job,
  type JobsOptions,
} from "bullmq";
import { inArray, sql } from "drizzle-orm";
import type { Redis } from "ioredis";
import type { Database, Transaction } from "../db/client.ts";
import { outbox } from "../db/schema.ts";
import {
  EMAIL_ATTEMPTS,
  EMAIL_FIRST_RETRY_MS,
  EMAIL_SEND_JOB,
  EmailDeliveryBusy,
  type EmailKinds,
  type EmailSendData,
  failQueuedEmail,
  sendQueuedEmail,
} from "../email/send.ts";
import type { EmailService } from "../email/test-email.ts";
import { reportJobFailures } from "../error-reporting/jobs.ts";
import {
  type ErrorReporter,
  noopErrorReporter,
} from "../error-reporting/reporter.ts";
import { ITEMS_INDEX_JOB } from "../items/common.ts";
import { indexItems } from "../items/jobs.ts";
import { NOTIFICATION_SUMMARY_EMAIL } from "../email/notification-summary.ts";
import { NOTIFICATION_EMAIL } from "../email/notification.ts";
import {
  NOTIFICATION_DELIVERY_JOB,
  deliverNotification,
} from "../notifications/delivery.ts";
import type { MembershipServices } from "../organizations/organizations.ts";
import { availableWorkflowSteps } from "../workflows/catalog.ts";
import { workflowRunsOf } from "../workflows/moves.ts";
import {
  type SystemStepJob,
  WORKFLOW_STEP_JOB,
  systemWork,
} from "../workflows/system.ts";
import { workspaceOfOrganization } from "../workspaces/access.ts";
import { createModuleContext } from "./context.ts";
import {
  MODULE_DISABLED_JOB,
  MODULE_ENABLED_JOB,
  isModuleEnabled,
} from "./enabled.ts";
import { jobDecision, parkJob } from "./jobs.ts";
import type {
  EventEnvelope,
  ModuleLogger,
  ModuleWorkspace,
} from "./manifest.ts";
import { type QueuedJob, jobModule } from "./outbox.ts";
import type { ModuleRegistry } from "./registry.ts";

/** A logger that can tag its messages, such as pino's. */
export interface RuntimeLogger extends ModuleLogger {
  child(bindings: Record<string, unknown>): ModuleLogger;
}

export interface ModuleRuntimeOptions {
  /** `encryptionKey` is needed to read a module's secret settings. */
  services: MembershipServices & { encryptionKey?: Buffer };
  registry: ModuleRegistry;
  /**
   * A Valkey connection for BullMQ, with `maxRetriesPerRequest: null`. Not
   * the cache connection, which fails fast.
   */
  connection: Redis;
  log: RuntimeLogger;
  /** Prefixes BullMQ's keys. Defaults to `mediaapp`. */
  prefix?: string;
  /** How often the relay looks for new outbox rows. Defaults to 1 second. */
  pollMs?: number;
  /** Rows the relay claims at a time. Defaults to 100. */
  batchSize?: number;
  /**
   * Jobs each worker runs at once. Defaults to 10; the worker of notification
   * emails runs 5 at most.
   */
  concurrency?: number;
  /** Passed to every handler's `ctx`; see `createModuleContext`. */
  slowTransactionMs?: number;
  /**
   * The install's email and the kinds of email core sends, for the
   * `core.email-send` job. Without a transport, notifications queue no email,
   * and emails queued before fail as `error.email.not_configured`.
   */
  email?: { service?: EmailService | undefined; kinds?: EmailKinds };
  /** Where failed jobs and relay errors are reported. Defaults to none. */
  errorReporter?: ErrorReporter;
}

export interface ModuleRuntime {
  /** Starts the relay and the workers. */
  start(): void;
  /** Relays one batch of outbox rows; returns how many. */
  relayOnce(): Promise<number>;
  /** Relays until the outbox is empty. */
  flush(): Promise<void>;
  /** Stops the relay and lets running handlers finish. */
  close(): Promise<void>;
}

/** How long a claimed row is skipped by other relays. */
const LEASE_SECONDS = 30;

/** What an event job in BullMQ carries: one event for one subscriber. */
interface Delivery {
  moduleId: string;
  event: EventEnvelope;
}

/** Thrown by `saveProgress` to stop a job whose module was disabled. */
class JobParked extends Error {
  override name = "JobParked";
}

const JOB_OPTIONS: JobsOptions = {
  attempts: 5,
  backoff: { type: "exponential", delay: 1_000 },
  // Kept for an hour so a repeated relay of the same row is ignored.
  removeOnComplete: { age: 3_600 },
  removeOnFail: { age: 7 * 86_400 },
};

/**
 * Email rides out a mail server outage: the first retry after 30 seconds,
 * each wait twice the last, about four hours in all (#104).
 */
export const EMAIL_JOB_OPTIONS: JobsOptions = {
  ...JOB_OPTIONS,
  attempts: EMAIL_ATTEMPTS,
  backoff: { type: "exponential", delay: EMAIL_FIRST_RETRY_MS },
};

/** The emails about notifications: one for each, and summaries. */
const NOTIFICATION_EMAILS: ReadonlySet<string> = new Set([
  NOTIFICATION_EMAIL,
  NOTIFICATION_SUMMARY_EMAIL,
]);

/** Of those, how many are sent at once. */
const NOTIFICATION_EMAILS_AT_ONCE = 5;

const isNotificationEmail = ({ name, data }: QueuedJob): boolean =>
  name === EMAIL_SEND_JOB &&
  NOTIFICATION_EMAILS.has((data as EmailSendData).type);

/** Core's jobs that leave something to mark as failed. */
const GIVEN_UP_JOBS: ReadonlySet<string> = new Set([
  EMAIL_SEND_JOB,
  WORKFLOW_STEP_JOB,
]);

/** Failed jobs read at a time when the runtime starts. */
const FAILED_PAGE = 100;

/** Runs `work` in a transaction that may read every organization's outbox. */
function asRelay<T>(
  db: Database,
  work: (tx: Transaction) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.outbox_relay', 'on', true)`);
    return work(tx);
  });
}

/**
 * The relay from the outbox to BullMQ, and the workers that deliver events
 * and run jobs (module contract, sections 7, 8 and 10).
 */
export function createModuleRuntime({
  services,
  registry,
  connection,
  log,
  prefix = "mediaapp",
  pollMs = 1_000,
  batchSize = 100,
  concurrency = 10,
  slowTransactionMs,
  email,
  errorReporter = noopErrorReporter,
}: ModuleRuntimeOptions): ModuleRuntime {
  const events = new Queue<Delivery>("events", { connection, prefix });
  const jobs = new Queue<QueuedJob>("jobs", { connection, prefix });
  // One change can notify hundreds of people. Their emails have a queue and a
  // worker of their own, so that a slow mail server holds up neither the
  // inbox nor any other job (#202).
  const notificationEmails = new Queue<QueuedJob>("notification-emails", {
    connection,
    prefix,
  });

  const subscribers = new Map<string, string[]>();
  for (const manifest of registry.modules) {
    for (const name of Object.keys(manifest.events?.subscribes ?? {})) {
      subscribers.set(name, [...(subscribers.get(name) ?? []), manifest.id]);
    }
  }

  const contextFor = (
    moduleId: string,
    orgId: string,
    tags: Record<string, unknown>,
    actorId?: string,
    workspace?: ModuleWorkspace,
  ) =>
    createModuleContext({
      services,
      registry,
      moduleId,
      orgId,
      log: log.child({ moduleId, orgId, ...tags }),
      ...(slowTransactionMs === undefined ? {} : { slowTransactionMs }),
      ...(actorId === undefined ? {} : { actorId }),
      ...(workspace === undefined ? {} : { workspace }),
    });

  /**
   * The workspace an event or a job was created in, as its handler's
   * `ctx.workspace`. Handlers act for the whole organization, so an archived
   * workspace is found too.
   */
  const workspaceOf = (orgId: string, workspaceId: string | undefined) =>
    workspaceId === undefined
      ? Promise.resolve(undefined)
      : workspaceOfOrganization(services.db, orgId, workspaceId);

  async function relayOnce(): Promise<number> {
    // 1. Claim a batch in a short transaction, in the order the rows were
    // written (module contract, section 10). Relays claim one at a time, and
    // a row waits while another relay still holds an earlier one of its
    // organization, so neither a second relay nor a failed hand-over lets a
    // later row pass an earlier one.
    const claimed = await asRelay(services.db, async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended('core.outbox_relay', 0))`,
      );
      const { rows } = await tx.execute<{
        id: string;
        kind: "event" | "job";
        body: unknown;
      }>(sql`
        with due as materialized (
          -- Picked once, in a CTE: as a subquery of the update, PostgreSQL
          -- may run it again for every row and pick others each time.
          select o.id from core.outbox o
          where o.available_at <= now()
            and not exists (
              select 1 from core.outbox held
              where held.org_id = o.org_id and held.seq < o.seq
                and held.available_at > now()
            )
          order by o.seq
          limit ${batchSize}
          for update skip locked
        ), claimed as (
          update core.outbox o
          set available_at = now() + make_interval(secs => ${LEASE_SECONDS})
          from due where o.id = due.id
          returning o.id, o.kind, o.body, o.seq
        )
        select id, kind, body from claimed order by seq`);
      return rows;
    });
    if (claimed.length === 0) return 0;

    // 2. Hand them to BullMQ with no transaction open. The outbox id is the
    // job id, so a row relayed twice is added once.
    const deliveries = [];
    type Run = { name: string; data: QueuedJob; opts: JobsOptions };
    const runs: Run[] = [];
    const emails: Run[] = [];
    for (const row of claimed) {
      if (row.kind === "event") {
        const event = row.body as EventEnvelope;
        for (const moduleId of subscribers.get(event.name) ?? []) {
          deliveries.push({
            name: event.name,
            data: { moduleId, event },
            opts: { ...JOB_OPTIONS, jobId: `${row.id}_${moduleId}` },
          });
        }
      } else {
        const job = row.body as QueuedJob;
        (isNotificationEmail(job) ? emails : runs).push({
          name: job.name,
          data: job,
          opts: {
            ...(job.name === EMAIL_SEND_JOB ? EMAIL_JOB_OPTIONS : JOB_OPTIONS),
            jobId: row.id,
          },
        });
      }
    }
    if (deliveries.length > 0) await events.addBulk(deliveries);
    if (runs.length > 0) await jobs.addBulk(runs);
    if (emails.length > 0) await notificationEmails.addBulk(emails);

    // 3. Delete them in a second transaction.
    await asRelay(services.db, (tx) =>
      tx.delete(outbox).where(
        inArray(
          outbox.id,
          claimed.map((row) => row.id),
        ),
      ),
    );
    return claimed.length;
  }

  async function deliver(job: Job<Delivery>): Promise<void> {
    const { moduleId, event } = job.data;
    const handler = registry.module(moduleId)?.events?.subscribes?.[event.name];
    if (!handler) return;
    // A disabled module does not receive the event, and it is not kept for
    // later (module contract, section 7).
    if (!(await isModuleEnabled(services, event.orgId, moduleId))) return;
    await handler(
      contextFor(
        moduleId,
        event.orgId,
        { eventId: event.id },
        // A notification sent from the handler leaves out who caused the event.
        event.actor.type === "user" ? event.actor.id : undefined,
        await workspaceOf(event.orgId, event.workspaceId),
      ),
      event,
    );
  }

  /**
   * Runs a module's `onEnable` or `onDisable`, if the module is still in the
   * state the job was queued for. Turned back since, the job does nothing:
   * the later change queued its own.
   */
  async function runLifecycle(queued: QueuedJob): Promise<void> {
    const { moduleId } = queued.data as { moduleId: string };
    const manifest = registry.module(moduleId);
    if (!manifest) return;
    const enabling = queued.name === MODULE_ENABLED_JOB;
    if (!enabling && queued.name !== MODULE_DISABLED_JOB) {
      throw new Error(`core has no job "${queued.name}"`);
    }
    const hook = enabling ? manifest.onEnable : manifest.onDisable;
    if (!hook) return;
    if (
      (await isModuleEnabled(services, queued.orgId, moduleId)) !== enabling
    ) {
      return;
    }
    await hook(contextFor(moduleId, queued.orgId, { jobId: queued.id }));
  }

  /** Has a module do a step of the system (module contract, section 14). */
  async function runSystemStep(queued: QueuedJob): Promise<void> {
    const { orgId, id: jobId } = queued;
    const job = queued.data as SystemStepJob;
    const work = await systemWork(services.db, registry, orgId, job);
    if (!work) return;
    await work.run(
      contextFor(
        job.moduleId,
        orgId,
        { jobId, stepId: job.stepId },
        undefined,
        await workspaceOf(orgId, work.workspaceId),
      ),
      work.step,
    );
  }

  /** Runs one of core's own jobs. */
  async function runCore(
    queued: QueuedJob,
    job: Job<QueuedJob>,
    token: string | undefined,
  ): Promise<void> {
    if (queued.name === ITEMS_INDEX_JOB) {
      await indexItems(
        contextFor("core", queued.orgId, { jobId: queued.id }),
        queued.data,
      );
      return;
    }
    if (queued.name === NOTIFICATION_DELIVERY_JOB) {
      await deliverNotification(
        { ...services, email: email?.service },
        registry,
        queued,
      );
      return;
    }
    if (queued.name === WORKFLOW_STEP_JOB) {
      await runSystemStep(queued);
      return;
    }
    if (queued.name === EMAIL_SEND_JOB) {
      try {
        await sendQueuedEmail(
          {
            db: services.db,
            encryptionKey: services.encryptionKey,
            email: email?.service,
            kinds: email?.kinds ?? {},
            log: log.child({ jobId: queued.id }),
          },
          queued,
          { lastAttempt: job.attemptsMade + 1 >= (job.opts.attempts ?? 1) },
        );
      } catch (error) {
        if (!(error instanceof EmailDeliveryBusy)) throw error;
        // Another run is sending it. Look again later, without using up
        // one of its attempts.
        await job.moveToDelayed(Date.now() + EMAIL_FIRST_RETRY_MS, token);
        throw new DelayedError();
      }
      return;
    }
    await runLifecycle(queued);
  }

  async function run(job: Job<QueuedJob>, token?: string): Promise<void> {
    const queued = job.data;
    const moduleId = jobModule(queued.name);
    if (moduleId === "core") return runCore(queued, job, token);
    const definition = registry.module(moduleId)?.jobs?.[queued.name];
    if (!definition) {
      throw new Error(`no installed module has job "${queued.name}"`);
    }
    let progress = queued.progress;
    const decision = await jobDecision(services, moduleId, queued, definition);
    if (decision === "drop") return;
    if (decision === "park") {
      await parkJob(services, moduleId, queued, definition, progress);
      return;
    }
    try {
      await definition.run(
        contextFor(
          moduleId,
          queued.orgId,
          { jobId: queued.id },
          undefined,
          await workspaceOf(queued.orgId, queued.workspaceId),
        ),
        queued.data,
        {
          id: queued.id,
          resumed: queued.resumed,
          progress,
          async saveProgress(value) {
            progress = value ?? null;
            // A retry after a failure starts from here too.
            await job.updateData({ ...queued, progress });
            if (!(await isModuleEnabled(services, queued.orgId, moduleId))) {
              throw new JobParked();
            }
          },
        },
      );
    } catch (error) {
      if (!(error instanceof JobParked)) throw error;
      await parkJob(services, moduleId, queued, definition, progress);
    }
  }

  let workers: Worker[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let relaying: Promise<unknown> = Promise.resolve();

  // Emails and steps of the system whose job the queue gave up on, by job id,
  // until they are marked failed. Usually `sendQueuedEmail` has done so for an
  // email already. Kept here because the database may be what the job could not
  // reach; BullMQ keeps failed jobs too, so a restart finds them again.
  const givenUp = new Map<string, QueuedJob>();

  function noteGivenUp(job: Job | undefined): void {
    // `finishedOn` is set only when no attempt is left.
    if (job?.id && GIVEN_UP_JOBS.has(job.name) && job.finishedOn) {
      givenUp.set(job.id, job.data as QueuedJob);
    }
  }

  async function readGivenUp(): Promise<void> {
    for (const queue of [jobs, notificationEmails]) {
      for (let start = 0; !stopped; start += FAILED_PAGE) {
        const failed = await queue.getFailed(start, start + FAILED_PAGE - 1);
        for (const job of failed) noteGivenUp(job);
        if (failed.length < FAILED_PAGE) break;
      }
    }
  }

  async function settleGivenUp(): Promise<void> {
    for (const [id, queued] of givenUp) {
      if (queued.name === WORKFLOW_STEP_JOB) {
        const { orgId } = queued;
        await workflowRunsOf(contextFor("core", orgId, { jobId: id }), () =>
          availableWorkflowSteps(services, registry, orgId),
        ).giveUp(queued.data as SystemStepJob);
        // Read again after a restart, it could fail a step that its module has
        // been told of anew since: once that was off, or the item was trashed.
        await jobs.remove(id);
      } else {
        await failQueuedEmail(
          { db: services.db, log: log.child({ jobId: id }) },
          queued,
        );
      }
      givenUp.delete(id);
    }
  }

  const poll = () => {
    if (stopped) return;
    relaying = (async () => {
      try {
        while ((await relayOnce()) === batchSize);
        await settleGivenUp();
      } catch (error) {
        log.error({ err: error }, "outbox relay failed; retrying");
        errorReporter.capture(error, { tags: { component: "outbox-relay" } });
      }
    })();
    void relaying.then(() => {
      if (!stopped) timer = setTimeout(poll, pollMs);
    });
  };

  return {
    start() {
      workers = [
        new Worker<Delivery>("events", deliver, {
          connection,
          prefix,
          concurrency,
        }),
        new Worker<QueuedJob>("jobs", run, { connection, prefix, concurrency }),
        new Worker<QueuedJob>(notificationEmails.name, run, {
          connection,
          prefix,
          concurrency: Math.min(concurrency, NOTIFICATION_EMAILS_AT_ONCE),
        }),
      ];
      for (const worker of workers) {
        const report = reportJobFailures(errorReporter, worker.name);
        worker.on("failed", (job: Job | undefined, error: Error) => {
          log.error(
            { err: error, job: job?.name, jobId: job?.id },
            "job failed",
          );
          report(job, error);
          noteGivenUp(job);
        });
        worker.on("error", (error) => {
          log.error({ err: error }, "job worker error");
          errorReporter.capture(error, {
            tags: { component: "worker", queue: worker.name },
          });
        });
      }
      readGivenUp().catch((error: unknown) => {
        if (stopped) return;
        log.error({ err: error }, "failed jobs could not be read");
      });
      poll();
    },
    relayOnce,
    async flush() {
      while ((await relayOnce()) > 0);
    },
    async close() {
      stopped = true;
      clearTimeout(timer);
      await relaying;
      await Promise.all(workers.map((worker) => worker.close()));
      await Promise.all(
        [events, jobs, notificationEmails].map((queue) => queue.close()),
      );
    },
  };
}
