/**
 * The backend never returns human-readable text. Errors carry a stable code
 * plus parameters, and the frontend translates them.
 */
export type ErrorCode = `error.${string}`;

/** A JSON value that can travel in an error's parameters. */
export type ErrorParam =
  | string
  | number
  | boolean
  | null
  | readonly ErrorParam[]
  | { readonly [key: string]: ErrorParam };

export interface AppError {
  code: ErrorCode;
  params: Record<string, ErrorParam>;
}

export function appError(
  code: ErrorCode,
  params: AppError["params"] = {},
): AppError {
  return { code, params };
}

/** Where in the request a validation issue was found. */
export type RequestPart = "body" | "query" | "params";

/** Why a request value was refused. The frontend turns it into a sentence. */
export type ValidationIssueCode =
  | "missing"
  | "invalid_type"
  | "too_short"
  | "too_long"
  | "too_small"
  | "too_big"
  | "invalid_format"
  | "invalid_value"
  | "unknown_field";

/**
 * One refused value, in the `issues` parameter of `error.request.invalid`.
 * `field` is a dotted path, empty for the part as a whole.
 */
export type ValidationIssue = {
  in: RequestPart;
  field: string;
  code: ValidationIssueCode;
  /** Bounds, for `too_short`, `too_long`, `too_small` and `too_big`. */
  minimum?: number;
  maximum?: number;
  /** The expected format, for `invalid_format`, such as `uuid` or `email`. */
  format?: string;
  /** The accepted values, for `invalid_value` when they are a fixed list. */
  allowed?: readonly (string | number | boolean | null)[];
};
