// Better Auth answers with English text and its own codes, such as
// { "message": "Invalid email or password", "code": "INVALID_EMAIL_OR_PASSWORD" }.
// The API returns stable codes with parameters instead, and the frontend
// translates them (AGENTS.md, API and i18n rules). This is the one place that
// maps one to the other.
import type { ErrorParam } from "@mediaapp/shared";

/** Better Auth's code, then ours. The HTTP status is kept. */
export const AUTH_ERROR_CODES: Readonly<Record<string, string>> = {
  // Signing in and sessions
  INVALID_EMAIL_OR_PASSWORD: "error.auth.invalid_credentials",
  EMAIL_NOT_VERIFIED: "error.auth.email_not_verified",
  UNAUTHORIZED: "error.auth.unauthenticated",
  SESSION_EXPIRED: "error.auth.session_expired",
  SESSION_NOT_FRESH: "error.auth.session_expired",
  // Passwords
  INVALID_PASSWORD: "error.auth.invalid_password",
  PASSWORD_TOO_SHORT: "error.auth.password_too_short",
  PASSWORD_TOO_LONG: "error.auth.password_too_long",
  CREDENTIAL_ACCOUNT_NOT_FOUND: "error.auth.no_password",
  PASSWORD_ALREADY_SET: "error.auth.password_already_set",
  USER_ALREADY_HAS_PASSWORD: "error.auth.password_already_set",
  // Links sent by email
  INVALID_TOKEN: "error.auth.invalid_token",
  TOKEN_EXPIRED: "error.auth.invalid_token",
  // Features that are off
  EMAIL_PASSWORD_SIGN_UP_DISABLED: "error.auth.sign_up_disabled",
  RESET_PASSWORD_DISABLED: "error.auth.password_reset_disabled",
  CHANGE_EMAIL_DISABLED: "error.auth.email_change_disabled",
  EMAIL_CAN_NOT_BE_UPDATED: "error.auth.email_change_disabled",
  VERIFICATION_EMAIL_NOT_ENABLED: "error.auth.email_verification_disabled",
  EMAIL_ALREADY_VERIFIED: "error.auth.email_already_verified",
  // Accounts
  USER_NOT_FOUND: "error.auth.user_not_found",
  USER_ALREADY_EXISTS: "error.auth.user_exists",
  USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL: "error.auth.user_exists",
  // Origins and redirects
  INVALID_ORIGIN: "error.request.origin_untrusted",
  MISSING_OR_NULL_ORIGIN: "error.request.origin_untrusted",
  CROSS_SITE_NAVIGATION_LOGIN_BLOCKED: "error.request.origin_untrusted",
  INVALID_CALLBACK_URL: "error.auth.redirect_untrusted",
  INVALID_REDIRECT_URL: "error.auth.redirect_untrusted",
  INVALID_ERROR_CALLBACK_URL: "error.auth.redirect_untrusted",
  INVALID_NEW_USER_CALLBACK_URL: "error.auth.redirect_untrusted",
  CALLBACK_URL_REQUIRED: "error.auth.redirect_untrusted",
  // Malformed requests
  VALIDATION_ERROR: "error.request.invalid",
  MISSING_FIELD: "error.request.invalid",
  FIELD_NOT_ALLOWED: "error.request.invalid",
  BODY_MUST_BE_AN_OBJECT: "error.request.invalid",
  INVALID_EMAIL: "error.request.invalid",
};

/** For a Better Auth error that has no mapping yet. Logged when used. */
export const AUTH_FALLBACK_CODE = "error.auth.failed";

export interface TranslatedError {
  status: number;
  body: { code: string; params: Record<string, ErrorParam> };
  /** A Better Auth code with no mapping, to log. */
  unmapped?: string;
}

function parse(body: string | null): unknown {
  if (!body) return null;
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}

/** Translates a Better Auth error response (status 400 or above). */
export function translateAuthError(
  status: number,
  body: string | null,
  retryAfter: string | null,
): TranslatedError {
  if (status === 429) {
    const seconds = Number(retryAfter ?? Number.NaN);
    return {
      status,
      body: {
        code: "error.auth.rate_limited",
        // Better Auth always sends it; a minute is its default window.
        params: { retryAfter: seconds > 0 ? Math.ceil(seconds) : 60 },
      },
    };
  }
  const parsed = parse(body);
  const code =
    parsed && typeof parsed === "object" && "code" in parsed
      ? String(parsed.code)
      : undefined;
  // Codes core sets itself, such as error.service.unavailable, pass through.
  if (code?.startsWith("error.")) {
    return { status, body: { code, params: {} } };
  }
  const mapped = code === undefined ? undefined : AUTH_ERROR_CODES[code];
  if (mapped) return { status, body: { code: mapped, params: {} } };
  if (code === undefined) {
    if (status === 404) {
      return { status, body: { code: "error.route.not_found", params: {} } };
    }
    if (status === 401) {
      return {
        status,
        body: { code: "error.auth.unauthenticated", params: {} },
      };
    }
  }
  return {
    status,
    body: { code: AUTH_FALLBACK_CODE, params: {} },
    unmapped: code ?? `status ${status}`,
  };
}

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A copy of `value` without the given keys. */
function omit(value: Json, keys: readonly string[]): Json {
  return Object.fromEntries(
    Object.entries(value).filter(([key]) => !keys.includes(key)),
  );
}

/**
 * Keeps a successful Better Auth JSON response free of English text and of
 * session tokens: the browser holds the session in an HttpOnly cookie, so
 * script never needs a token.
 */
export function cleanAuthSuccess(body: unknown): unknown {
  const withoutToken = (value: unknown) =>
    isObject(value) ? omit(value, ["token"]) : value;
  // list-sessions answers with an array of sessions.
  if (Array.isArray(body)) return body.map(withoutToken);
  if (!isObject(body)) return body;
  const kept = omit(body, ["message", "token"]);
  if ("session" in kept) kept["session"] = withoutToken(kept["session"]);
  return kept;
}
