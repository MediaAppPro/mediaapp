import type { AppError, ErrorCode } from "@mediaapp/shared";

export interface CoreErrorOptions {
  /** The failure underneath, such as Valkey's connection error. */
  cause?: unknown;
  /**
   * Whether the error reporter receives it. By default only a 5xx status is
   * reported; a 5xx that means "not configured" passes `false`, so it does
   * not send an event per request.
   */
  report?: boolean;
}

/**
 * An expected failure with a stable code for the frontend to translate. The
 * HTTP layer turns it into a response with `status` and `{ code, params }`.
 */
export class CoreError extends Error {
  override name = "CoreError";

  readonly code: ErrorCode;
  readonly status: number;
  readonly params: AppError["params"];
  /** Whether the error reporter receives it; see `CoreErrorOptions`. */
  readonly report: boolean;

  constructor(
    code: ErrorCode,
    status: number,
    params: AppError["params"] = {},
    options: CoreErrorOptions = {},
  ) {
    super(code, options.cause === undefined ? {} : { cause: options.cause });
    this.code = code;
    this.status = status;
    this.params = params;
    this.report = options.report ?? status >= 500;
  }

  toJSON(): AppError {
    return { code: this.code, params: this.params };
  }
}
