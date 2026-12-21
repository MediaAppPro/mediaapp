/** Tags on a reported error, such as `user_id` and `org_id`. */
export type ErrorTags = Readonly<Record<string, string>>;

/**
 * Where unexpected errors go. The host builds one at startup: the no-op one
 * when no DSN is set, so callers never check whether reporting is on.
 */
export interface ErrorReporter {
  /**
   * Reports an error nothing handled. Never throws and never waits: sending
   * happens in the background.
   */
  capture(error: unknown, tags?: ErrorTags): void;
  /**
   * Sends what is still queued, before the process exits. Resolves `false`
   * when the time ran out first.
   */
  flush(timeoutMs: number): Promise<boolean>;
}

/** Reports nothing. The reporter of every install without a DSN. */
export const noopErrorReporter: ErrorReporter = Object.freeze({
  capture: () => undefined,
  flush: () => Promise.resolve(true),
});
