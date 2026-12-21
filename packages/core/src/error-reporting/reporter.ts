/** Tags on a reported error, such as `user_id` and `org_id`. */
export type ErrorTags = Readonly<Record<string, string>>;

/** What is known about where an error happened. */
export interface CaptureContext {
  tags?: ErrorTags;
  /**
   * The trace the error belongs to, from the request's `sentry-trace` and
   * `baggage` headers. Without it the error starts a trace of its own.
   */
  trace?: { sentryTrace?: string; baggage?: string };
  /** The request, as its method and route pattern, such as `/api/items/:id`. */
  request?: { method: string; url: string };
}

/**
 * Where unexpected errors go. The host builds one at startup: the no-op one
 * when no DSN is set, so callers never check whether reporting is on.
 */
export interface ErrorReporter {
  /**
   * Reports an error nothing handled, with exactly the tags and trace given,
   * so nothing from another request or job is attached. Never throws and
   * never waits: sending happens in the background.
   */
  capture(error: unknown, context?: CaptureContext): void;
  /**
   * A value that must never be sent, known only after start, such as the
   * first-run setup token.
   */
  redact(value: string): void;
  /**
   * Sends what is still queued, before the process exits. Resolves `false`
   * when the time ran out first.
   */
  flush(timeoutMs: number): Promise<boolean>;
}

/** Reports nothing. The reporter of every install without a DSN. */
export const noopErrorReporter: ErrorReporter = Object.freeze({
  capture: () => undefined,
  redact: () => undefined,
  flush: () => Promise.resolve(true),
});
