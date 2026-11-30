/**
 * The backend never returns human-readable text. Errors carry a stable code
 * plus parameters, and the frontend translates them.
 */
export type ErrorCode = `error.${string}`;

export interface AppError {
  code: ErrorCode;
  params: Record<string, string | number>;
}

export function appError(
  code: ErrorCode,
  params: AppError["params"] = {},
): AppError {
  return { code, params };
}
