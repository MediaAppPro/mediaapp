import type { AppError, ErrorCode } from "@mediaapp/shared";

/**
 * An expected failure with a stable code for the frontend to translate. The
 * HTTP layer turns it into a response with `status` and `{ code, params }`.
 */
export class CoreError extends Error {
  override name = "CoreError";

  readonly code: ErrorCode;
  readonly status: number;
  readonly params: AppError["params"];

  constructor(
    code: ErrorCode,
    status: number,
    params: AppError["params"] = {},
  ) {
    super(code);
    this.code = code;
    this.status = status;
    this.params = params;
  }

  toJSON(): AppError {
    return { code: this.code, params: this.params };
  }
}
