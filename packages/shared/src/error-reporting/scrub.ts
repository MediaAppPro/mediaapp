// What never leaves an install in an error report (#140), whatever the
// settings: passwords, cookies, session tokens, the Authorization header,
// invitation and reset links, the secret environment values, request bodies
// and file contents. The user's email, name and IP address leave only with
// SENTRY_SEND_PII. The API and the web app both run every event, breadcrumb
// and log record through this before it is sent, so it lives in `shared` and
// uses nothing from Node.js or the browser.

/** What a removed value is replaced with. */
export const FILTERED = "[Filtered]";

/** Longer strings are cut, so no body or file content leaves whole. */
export const MAX_STRING_LENGTH = 2048;

const TRUNCATED = "…[truncated]";

export interface ScrubOptions {
  /** Exact values that must never appear, such as the database URL. */
  secrets?: readonly string[];
  /** SENTRY_SEND_PII: keep the user's email, name and IP address. */
  sendPii: boolean;
}

/** Plain JSON-like data, as an event, breadcrumb or log record is. */
type Data = Record<string, unknown>;

export interface Scrubber {
  /** An error event, before it is sent. Returns a scrubbed copy. */
  event<T extends object>(event: T): T;
  /** A breadcrumb, before it is kept. Returns a scrubbed copy. */
  breadcrumb<T extends object>(breadcrumb: T): T;
  /** A log record, before it is sent. Returns a scrubbed copy. */
  log<T extends object>(log: T): T;
}

// A key that names a secret: its value is replaced whatever it is. Matched
// against the whole key and its last dotted segment, so
// `req.headers.authorization` and `authorization` both match.
const SECRET_KEY =
  /auth|token|secret|session|passw|pwd|cookie|jwt|bearer|csrf|xsrf|credential|verifier|saml|dsn|key|smtp|database[-_]?url|cache[-_]?url|^sid$/i;

// A key that holds a request body, a file or a query string: its value is
// replaced.
const BODY_KEY =
  /^(body|raw[-_]?body|payload|file[-_]?content|query[-_]?string|url\.query)$/i;

// URL parameters that carry a one-time secret in sign-in and SSO flows.
const SECRET_PARAMETER = /^(code|state|otp|nonce)$/i;

// A key that holds the user's address, email or name: removed unless
// SENTRY_SEND_PII.
const PII_KEY =
  /^(ip|ip[-_]?address|client[-_]?ip|client\.address|remote[-_]?address|x-forwarded-for|x-real-ip|forwarded|x-mediaapp-client-ip|e-?mail|e-?mail[-_]?address|user[-_]?name|display[-_]?name|full[-_]?name|first[-_]?name|last[-_]?name)$/i;

// `name` is personal only on a person: `user.name`, or `name` inside a
// `user`, `member` or similar object.
const PERSON =
  /^(user|member|inviter|invitee|owner|author|actor|recipient|person|profile)s?$/i;

// A key that holds a URL: its query and fragment are removed, because
// invitation and reset links carry their token there.
const URL_KEY =
  /((^|[-_])(url|href|referr?er|from|to)|^url\.(full|path|original)|^http\.(target|url))$/i;

// The request headers that are kept; every other header is removed.
const HEADER_ALLOW_LIST = new Set([
  "user-agent",
  "accept-language",
  "content-type",
  "content-length",
]);

// The parts of a request that never leave.
const REQUEST_DROPPED = new Set(["cookies", "data", "query_string", "env"]);

// The rules below have bounded repeats, so a long string cannot make them
// slow; strings are also cut before they run.

// `scheme://user:password@` anywhere in a string.
const URL_CREDENTIALS =
  /([a-z][a-z0-9+.-]{0,30}:\/\/)[^\s/@:"'<>]{0,256}:[^\s/@"'<>]{0,256}@/gi;

// `name=value` in a query string or fragment, or at the start of a word.
const URL_PARAMETER = /(^|[?#&;\s])([^=&#\s"'<>?]{1,64})=([^&#\s"'<>]*)/g;

// `"name": "value"` in JSON written into a message.
const JSON_PAIR =
  /"([^"\\]{1,64})"(\s{0,8}:\s{0,8})"((?:[^"\\]|\\.){0,4096})"/g;

// An Authorization header, or a bearer or basic credential, written as text.
const AUTHORIZATION =
  /\b((?:proxy-)?authorization\s{0,8}[:=]\s{0,8}(?:(?:bearer|basic|token)\s{1,8})?|bearer\s{1,8}|basic\s{1,8}(?=[a-z0-9+/]{8,}))[^\s,;"'<>]{1,4096}/gi;

// Links whose last path segment is a token.
const TOKEN_PATH =
  /(\/(?:reset-password|verify-email|magic-link|invite)\/)[^/?#\s"'<>]{1,4096}/gi;

// An email address, also with its `@` URL-encoded.
const EMAIL =
  /[\w.+-]{1,64}(?:@|%40)[a-z0-9-]{1,63}(?:\.[a-z0-9-]{1,63}){0,8}\.[a-z]{2,24}/gi;

// The most items of an array and fields of an object that are kept.
const MAX_ITEMS = 1000;

function isData(value: unknown): value is Data {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Bytes: a Buffer, a typed array, an ArrayBuffer, a Blob or a File.
function isBinary(value: object): boolean {
  return (
    value instanceof ArrayBuffer ||
    ArrayBuffer.isView(value) ||
    typeof (value as { arrayBuffer?: unknown }).arrayBuffer === "function"
  );
}

/** The last dotted segment of a key, and the segment or key above it. */
function nameOf(key: string, parent: string): [string, string] {
  const dot = key.lastIndexOf(".");
  if (dot === -1) return [key, parent];
  const above = key.slice(0, dot);
  return [key.slice(dot + 1), above.slice(above.lastIndexOf(".") + 1)];
}

/** Removes the query and the fragment of a URL. */
function withoutQuery(url: string): string {
  const end = url.search(/[?#]/);
  return end === -1 ? url : url.slice(0, end);
}

function cut(value: string, length: number): string {
  return value.length > length ? value.slice(0, length) + TRUNCATED : value;
}

export function createScrubber(options: ScrubOptions): Scrubber {
  // Longest first, so a secret that contains another is replaced whole.
  const secrets = [...new Set(options.secrets ?? [])]
    .filter((secret) => secret.length > 0)
    .flatMap((secret) => [secret, encodeURIComponent(secret)])
    .sort((a, b) => b.length - a.length);

  function isPersonal(key: string, parent: string): boolean {
    if (options.sendPii || !key) return false;
    const [name, above] = nameOf(key, parent);
    return (
      PII_KEY.test(key) ||
      PII_KEY.test(name) ||
      (name.toLowerCase() === "name" && PERSON.test(above))
    );
  }

  function isSecret(key: string): boolean {
    if (!key) return false;
    const [name] = nameOf(key, "");
    return (
      SECRET_KEY.test(key) ||
      SECRET_KEY.test(name) ||
      BODY_KEY.test(key) ||
      BODY_KEY.test(name)
    );
  }

  function isUrl(key: string): boolean {
    return !!key && (URL_KEY.test(key) || URL_KEY.test(nameOf(key, "")[0]));
  }

  function text(value: string): string {
    // Cut first with room for the secrets that end past the limit, so the
    // rules never run over a long string.
    let result = cut(value, MAX_STRING_LENGTH + 512);
    for (const secret of secrets) result = result.split(secret).join(FILTERED);
    result = result
      .replace(URL_CREDENTIALS, `$1${FILTERED}@`)
      .replace(AUTHORIZATION, `$1${FILTERED}`)
      .replace(JSON_PAIR, (match, name: string, colon: string) =>
        isSecret(name) || isPersonal(name, "")
          ? `"${name}"${colon}"${FILTERED}"`
          : match,
      )
      .replace(URL_PARAMETER, (match, mark: string, name: string) =>
        isSecret(name) || SECRET_PARAMETER.test(name) || isPersonal(name, "")
          ? `${mark}${name}=${FILTERED}`
          : match,
      )
      .replace(TOKEN_PATH, `$1${FILTERED}`);
    if (!options.sendPii) result = result.replace(EMAIL, FILTERED);
    return cut(result, MAX_STRING_LENGTH);
  }

  function walk(
    value: unknown,
    key: string,
    parent: string,
    seen: WeakSet<object>,
  ): unknown {
    if (isSecret(key) || isPersonal(key, parent)) return FILTERED;
    if (typeof value === "string") {
      return text(isUrl(key) ? withoutQuery(value) : value);
    }
    if (typeof value !== "object" || value === null) return value;
    if (isBinary(value)) return FILTERED;
    // Only a cycle is cut; the same object reached twice is kept twice.
    if (seen.has(value)) return FILTERED;
    seen.add(value);
    let copy: unknown[] | Data;
    if (Array.isArray(value)) {
      copy = value.slice(0, MAX_ITEMS).map((item) => walk(item, "", key, seen));
    } else {
      copy = {};
      for (const [field, item] of Object.entries(value).slice(0, MAX_ITEMS)) {
        // Field names are text too: a map can be keyed by an email address.
        copy[text(field)] = walk(item, field, key || parent, seen);
      }
    }
    seen.delete(value);
    return copy;
  }

  function scrub<T extends object>(value: T): T {
    return walk(value, "", "", new WeakSet()) as T;
  }

  // The body, cookies, query string and server environment never leave;
  // headers only from the allow-list.
  function request(value: Data): Data {
    const copy = Object.fromEntries(
      Object.entries(value).filter(([field]) => !REQUEST_DROPPED.has(field)),
    );
    const headers: Data = {};
    if (isData(value["headers"])) {
      for (const [name, item] of Object.entries(value["headers"])) {
        if (HEADER_ALLOW_LIST.has(name.toLowerCase())) headers[name] = item;
      }
    }
    copy["headers"] = headers;
    return copy;
  }

  function user(value: Data): Data {
    const fields = options.sendPii
      ? ["id", "email", "username", "name", "ip_address"]
      : ["id"];
    return Object.fromEntries(
      fields.filter((field) => field in value).map((f) => [f, value[f]]),
    );
  }

  // Local variables of stack frames can hold keys, tokens and rows.
  function withoutFrameVariables(value: unknown): void {
    if (!isData(value) || !isData(value["exception"])) return;
    const values = value["exception"]["values"];
    if (!Array.isArray(values)) return;
    for (const exception of values) {
      if (!isData(exception) || !isData(exception["stacktrace"])) continue;
      const frames = exception["stacktrace"]["frames"];
      if (!Array.isArray(frames)) continue;
      for (const frame of frames) if (isData(frame)) delete frame["vars"];
    }
  }

  return {
    event(event) {
      // The user is cut down before the walk, so with SENTRY_SEND_PII its
      // email and IP address are not taken for secrets or PII keys.
      const input: Data = { ...(event as Data) };
      const kept = isData(input["user"]) ? user(input["user"]) : undefined;
      delete input["user"];
      const copy = scrub(input);
      if (isData(copy["request"])) copy["request"] = request(copy["request"]);
      withoutFrameVariables(copy);
      if (kept) copy["user"] = kept;
      return copy as typeof event;
    },
    breadcrumb: scrub,
    log: scrub,
  };
}
