import type { ErrorReporter } from "./reporter.ts";

/** The parts of a BullMQ job that say what failed. */
export interface FailedJob {
  id?: string | undefined;
  name: string;
  attemptsMade: number;
  opts: { attempts?: number | undefined };
  data: unknown;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

function field(value: unknown, name: string): unknown {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)[name]
    : undefined;
}

/**
 * The tags of a failed job: the queue, the job's name, id and attempt, and
 * the module and organization it ran for. A module job's data is
 * `{ orgId, name, ... }`; an event delivery's is `{ moduleId, event: { orgId
 * } }`. The job's own data is never attached.
 */
export function failedJobTags(
  queue: string,
  job: FailedJob,
): Record<string, string> {
  const data = job.data;
  const event = field(data, "event");
  const name = text(field(data, "name")) ?? job.name;
  const dot = name.indexOf(".");
  const moduleId =
    text(field(data, "moduleId")) ??
    (dot === -1 ? undefined : name.slice(0, dot));
  const orgId = text(field(data, "orgId")) ?? text(field(event, "orgId"));
  const attempts = job.opts.attempts ?? 1;
  return {
    queue,
    job: job.name,
    ...(job.id ? { job_id: job.id } : {}),
    attempt: String(job.attemptsMade),
    last_attempt: String(job.attemptsMade >= attempts),
    ...(moduleId ? { module_id: moduleId } : {}),
    ...(orgId ? { org_id: orgId } : {}),
  };
}

/**
 * A BullMQ `failed` listener that reports each failed attempt, with the
 * job's tags and a trace of its own, so jobs running at once never share
 * tags or a trace.
 */
export function reportJobFailures(reporter: ErrorReporter, queue: string) {
  return (job: FailedJob | undefined, error: Error): void => {
    reporter.capture(error, {
      tags: job ? failedJobTags(queue, job) : { queue },
    });
  };
}
