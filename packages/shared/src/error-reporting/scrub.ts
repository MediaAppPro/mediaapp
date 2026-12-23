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
  /**
   * Adds a value that must never be sent, known only after start, such as
   * the first-run setup token.
   */
  addSecret(value: string): void;
}

// A key names a secret when one of its words does: `api_key`, `apiKey`,
// `auth` and `req.headers.authorization` do; `author`, `keyboard` and
// `monkey` only contain the letters. Its value is replaced whatever it is.
// Names written together (`authtoken`, `sessionid`) are one word here, so a
// word also counts when a secret word is part of it; the lookarounds leave
// out the ordinary words that contain one (author, authentic, secretary,
// possession, tokenizer).
const SECRET_WORD =
  /token(?!i[sz])|secret(?!ar)|(?<!pos|ob)session|passw|passphrase|passcode|pwd|cookie|credential|bearer|csrf|xsrf|verifier|jwt|jwk|saml|smtp|auth(?!or|entic)|authori[sz]ation|authentication|dsns?$|^sid$|(?:access|api|encryption|hmac|master|private|public|secret|shared|signing|ssh)key|^key(?:data|file|hash|id|pair|phrase|ring|store|value)s?$/;

// A word that ends in `key` is a secret (`apikey`, `streamkey`) unless it is
// one of these.
const KEY_WORD = /keys?$/;
const ORDINARY_KEY_WORD = /^(?:don|hoc|hot|joc|lac|mon|tur|val|whis)keys?$/;

// Names of two words, which may be written with a separator or a capital.
const SECRET_NAME = /(?:database|cache)[-_]?url|pass[-_ ]?word/i;

/** The parts of a key between separators and digits, in lower case. */
function partsOf(key: string): string[] {
  return key.toLowerCase().split(/[^\p{L}]+/u);
}

/** The words of a key, in lower case: `clientAPIKey2` is client, api, key. */
function wordsOf(key: string): string[] {
  const spaced = key
    .replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2")
    .replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, "$1 $2");
  return partsOf(spaced);
}

function namesSecret(name: string): boolean {
  // A separator may be URL-encoded: `session%5Ftoken`.
  const key = name.replace(/%[0-9a-f]{2}/gi, " ");
  return (
    SECRET_NAME.test(key) ||
    // Also with the capitals ignored, for a name in odd case (`tOKEN`).
    partsOf(key).some((part) => SECRET_WORD.test(part)) ||
    wordsOf(key).some(
      (word) =>
        SECRET_WORD.test(word) ||
        (KEY_WORD.test(word) && !ORDINARY_KEY_WORD.test(word)),
    )
  );
}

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

// An Authorization header, or a bearer credential, written as text.
const AUTHORIZATION =
  /\b((?:proxy-)?authorization\s{0,8}[:=]\s{0,8}(?:(?:bearer|basic|token)\s{1,8})?|bearer\s{1,8})[^\s,;"'<>]{1,4096}/gi;

// `Basic <credential>` without the header's name; see `basicCredential`.
const BASIC = /\b(basic\s{1,8})(?=[a-z0-9+/]{8,})([^\s,;"'<>]{1,4096})/gi;

// Words in one case, such as `validation`, `Username/password` or `FAILED.`.
const PLAIN_WORDS =
  /^(?:[A-Z]?[a-z]+(?:[-/][a-z]+)*|[A-Z]+(?:[-/][A-Z]+)*)[.:!?)\]]{0,3}$/;

// A Basic credential is `user:password` in base64. In words like the above,
// the colon can only be encoded as these two letters, at this place in a
// group of four; every other encoding of it has a digit or mixed case.
const ENCODED_COLON = /^(?:.{4})*.[jz][o-r]/;

// Links whose last path segment is a token.
const TOKEN_PATH =
  /(\/(?:reset-password|verify-email|magic-link|invite)\/)[^/?#\s"'<>]{1,4096}/gi;

// Drizzle's failed-query message ends with the query's bound values,
// `Failed query: …\nparams: …`: up to the first stack frame, or the end.
const QUERY_PARAMS = /(^|\n)params: [\s\S]{0,4096}?(?=\n\s{1,16}at |$)/g;

// An email address, also with its `@` URL-encoded.
const EMAIL =
  /[\w.+-]{1,64}(?:@|%40)[a-z0-9-]{1,63}(?:\.[a-z0-9-]{1,63}){0,8}\.[a-z]{2,24}/gi;

// A secret word in prose followed by its value: `password hunter2`,
// `token is abc`, `api key: xyz`, `secret=s`. After `:` or `=` the value is
// always replaced. After a space or `is`, only the words that commonly follow
// in a sentence are left alone, so `the token expired` and `password reset
// email sent` stay readable; see `proseSecret`.
const PROSE_SECRET =
  /\b(password|passwd|token|secret|api[-_ ]?key)\b(\s{0,8}[:=]\s{0,8}|\s{1,8}is\s{1,8}|\s{1,8})([^\s,;"'<>&]{1,4096})/gi;

// An IPv4 address. Not after `@`, `.` or a word character, so versions in
// paths (`fastify@5.12.8`) and version numbers are left alone.
const IPV4 =
  /(?<![\w.@-])(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?![\w.-])/g;

// An IPv6 address: eight groups, or fewer with `::`, optionally ending in an
// IPv4 address. Times (`12:30:45`) and names (`std::vec`) do not match.
const IPV6 =
  /(?<![\w:.])(?:(?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}|(?:[0-9a-f]{1,4}:){0,7}[0-9a-f]{0,4}::(?:[0-9a-f]{1,4}:){0,7}(?:[0-9a-f]{1,4}|(?:\d{1,3}\.){3}\d{1,3})?)(?![\w:.])/gi;

// The SDK's own data on an event: the trace header of the envelope
// (`dynamicSamplingContext`, with the DSN's public key) and the scopes. It is
// read when the envelope is built and is never part of the payload, so it
// passes through untouched, by reference.
const SDK_METADATA = "sdkProcessingMetadata";

// An event lists the installed packages with their versions under `modules`.
// A package's name is not a secret's name (`better-auth`), so a version there
// is kept; anything else is treated as in any other field.
const MODULES = "modules";
const VERSION = /^\d{1,5}(?:\.\d{1,5}){2}(?:-[a-z]{1,8}(?:\.\d{1,5}){0,2})?$/;

// The most items of an array and fields of an object that are kept.
const MAX_ITEMS = 1000;

// Deeper values are replaced; no event, breadcrumb or log record nests this
// far, and walking further could overflow the stack.
const MAX_DEPTH = 32;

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

/** A property's value, or a marker when reading it throws. */
const UNREADABLE = Symbol("unreadable");

function readField(value: object, field: string | number): unknown {
  try {
    return (value as Record<string | number, unknown>)[field];
  } catch {
    return UNREADABLE;
  }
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

// Words that follow a secret word in an ordinary sentence. Any other value
// is replaced, so a password made of letters only is still caught.
const SENTENCE_WORDS = new Set([
  "a",
  "an",
  "and",
  "changed",
  "does",
  "empty",
  "expired",
  "for",
  "from",
  "has",
  "hash",
  "in",
  "incorrect",
  "invalid",
  "is",
  "length",
  "link",
  "mismatch",
  "missing",
  "must",
  "not",
  "of",
  "or",
  "policy",
  "refresh",
  "required",
  "reset",
  "revoked",
  "rotated",
  "sent",
  "the",
  "to",
  "too",
  "updated",
  "was",
  "with",
  "wrong",
]);

function proseSecret(
  _match: string,
  word: string,
  separator: string,
  value: string,
): string {
  const assigned = /[:=]/.test(separator);
  return assigned || !SENTENCE_WORDS.has(value.toLowerCase())
    ? `${word}${separator}${FILTERED}`
    : `${word}${separator}${value}`;
}

// `Basic validation failed` stays readable: a word that cannot be a
// credential is left alone.
function basicCredential(match: string, scheme: string, value: string): string {
  return PLAIN_WORDS.test(value) && !ENCODED_COLON.test(value)
    ? match
    : `${scheme}${FILTERED}`;
}

export function createScrubber(options: ScrubOptions): Scrubber {
  // Longest first, so a secret that contains another is replaced whole.
  let secrets: string[] = [];
  function addSecrets(values: readonly string[]): void {
    secrets = [
      ...new Set([
        ...secrets,
        ...values
          .filter((secret) => secret.length > 0)
          .flatMap((secret) => [secret, encodeURIComponent(secret)]),
      ]),
    ].sort((a, b) => b.length - a.length);
  }
  addSecrets(options.secrets ?? []);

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
    return namesSecret(key) || BODY_KEY.test(key) || BODY_KEY.test(name);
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
      .replace(BASIC, basicCredential)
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
      .replace(QUERY_PARAMS, `$1params: ${FILTERED}`)
      .replace(PROSE_SECRET, proseSecret)
      .replace(TOKEN_PATH, `$1${FILTERED}`);
    if (!options.sendPii) {
      result = result
        .replace(EMAIL, FILTERED)
        .replace(IPV6, (match) => (/[0-9a-f]/i.test(match) ? FILTERED : match))
        .replace(IPV4, FILTERED);
    }
    return cut(result, MAX_STRING_LENGTH);
  }

  // Never throws: whatever cannot be read, such as a getter that throws or
  // a proxy, is replaced, and so is anything nested too deep.
  function walk(
    value: unknown,
    key: string,
    parent: string,
    depth: number,
    seen: WeakSet<object>,
  ): unknown {
    try {
      if (value === UNREADABLE) return FILTERED;
      if (
        depth === 2 &&
        parent === MODULES &&
        typeof value === "string" &&
        VERSION.test(value)
      ) {
        return value;
      }
      if (isSecret(key) || isPersonal(key, parent)) return FILTERED;
      if (typeof value === "string") {
        return text(isUrl(key) ? withoutQuery(value) : value);
      }
      if (typeof value !== "object" || value === null) return value;
      if (depth >= MAX_DEPTH || isBinary(value)) return FILTERED;
      // Only a cycle is cut; the same object reached twice is kept twice.
      if (seen.has(value)) return FILTERED;
      seen.add(value);
      try {
        return Array.isArray(value)
          ? items(value, key, depth, seen)
          : fields(value, key || parent, depth, seen);
      } finally {
        seen.delete(value);
      }
    } catch {
      return FILTERED;
    }
  }

  function items(
    value: unknown[],
    key: string,
    depth: number,
    seen: WeakSet<object>,
  ): unknown[] {
    const copy: unknown[] = [];
    const length = Math.min(value.length, MAX_ITEMS);
    for (let index = 0; index < length; index++) {
      copy.push(walk(readField(value, index), "", key, depth + 1, seen));
    }
    return copy;
  }

  function fields(
    value: object,
    parent: string,
    depth: number,
    seen: WeakSet<object>,
  ): Data {
    const copy: Data = {};
    for (const field of Object.keys(value).slice(0, MAX_ITEMS)) {
      if (depth === 0 && field === SDK_METADATA) {
        copy[field] = readField(value, field);
        continue;
      }
      // Field names are text too: a map can be keyed by an email address.
      copy[text(field)] = walk(
        readField(value, field),
        field,
        parent,
        depth + 1,
        seen,
      );
    }
    return copy;
  }

  function scrub<T extends object>(value: T): T {
    return walk(value, "", "", 0, new WeakSet()) as T;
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
      // The walk reads the event only through `readField`, so the rest
      // works on a plain copy and cannot throw.
      const copy = scrub(event) as unknown;
      if (!isData(copy)) return copy as typeof event;
      if (isData(copy["request"])) copy["request"] = request(copy["request"]);
      if (isData(copy["user"])) copy["user"] = user(copy["user"]);
      withoutFrameVariables(copy);
      return copy as typeof event;
    },
    breadcrumb: scrub,
    log: scrub,
    addSecret: (value) => addSecrets([value]),
  };
}
