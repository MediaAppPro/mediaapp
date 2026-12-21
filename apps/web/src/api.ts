// Sends the routes declared in `packages/shared`. An answer is checked
// against the route's schema; a refusal becomes an `ApiError` that carries
// the server's code and parameters, which the app translates (see
// `explain.ts`). The backend never sends text to show.
import {
  type ErrorParam,
  type RouteBody,
  type RouteDefinition,
  type RouteParams,
  type RouteQuery,
  type RouteResponse,
  REQUEST_ID_HEADER,
  WORKSPACE_HEADER,
  WORKSPACE_UNAVAILABLE,
  validationIssues,
} from "@mediaapp/shared";

/** No answer at all: no connection, or the server cannot be reached. */
export const UNREACHABLE = "error.network.unreachable";
/** An answer the route does not declare, such as a proxy's error page. */
export const UNEXPECTED = "error.response.unexpected";
/** The server's code for a request that does not match its route. */
export const INVALID = "error.request.invalid";
/** The server's own code for "try again shortly". */
export const UNAVAILABLE = "error.service.unavailable";

/** A request that was refused, or that got no usable answer. */
export class ApiError extends Error {
  /** The HTTP status, or 0 when there was no answer. */
  readonly status: number;
  readonly code: string;
  readonly params: Readonly<Record<string, ErrorParam>>;
  /**
   * The API's id for the request, from its `x-request-id` header, when it
   * sent one. An error report carries it, to be matched with the API's.
   */
  requestId?: string;

  constructor(
    status: number,
    code: string,
    params: Readonly<Record<string, ErrorParam>> = {},
  ) {
    super(code);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.params = params;
  }
}

export interface RouteInput<R extends RouteDefinition> {
  body?: RouteBody<R>;
  query?: RouteQuery<R>;
  params?: RouteParams<R>;
  /**
   * The workspace this one request names, in place of the app's current
   * one; null names none.
   */
  workspace?: string | null;
}

/** Sends one declared route and resolves to its checked answer. */
export type Api = <R extends RouteDefinition>(
  route: R,
  input?: RouteInput<R>,
) => Promise<RouteResponse<R>>;

type Values = Record<string, string | number | boolean | undefined>;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The route's address with its values filled in. A query value that is not
 * given is left out; a path without its value cannot be sent at all.
 */
function addressOf(route: RouteDefinition, input: RouteInput<never>): string {
  const params = (input.params ?? {}) as Values;
  const path = route.url.replace(/:(\w+)/g, (_, name: string) => {
    const value = params[name];
    if (value === undefined) throw new ApiError(0, INVALID);
    return encodeURIComponent(String(value));
  });
  const query = new URLSearchParams(
    Object.entries((input.query ?? {}) as Values).flatMap(
      ([key, value]): [string, string][] =>
        value === undefined ? [] : [[key, String(value)]],
    ),
  ).toString();
  return query ? `${path}?${query}` : path;
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

function refusal(status: number, body: unknown): ApiError {
  if (isObject(body) && typeof body["code"] === "string") {
    const params = isObject(body["params"]) ? body["params"] : {};
    return new ApiError(
      status,
      body["code"],
      params as Record<string, ErrorParam>,
    );
  }
  // No code: the answer came from something in front of the API.
  return new ApiError(status, status >= 502 ? UNAVAILABLE : UNEXPECTED);
}

/**
 * The app's way to the API. Requests go to the page's own origin with the
 * session cookie, and name the workspace the app works in, if any, in the
 * workspace header (#105, section 3). `fetcher` is replaced in tests.
 *
 * When the server answers that the app's workspace cannot be opened any
 * more (`error.workspace.unavailable`), `unavailable` is told its id. When
 * it answers true, the app loads again without it, and the request never
 * settles: the page waits for the app built anew instead of showing an
 * error. A request that names its own workspace gets the refusal.
 */
export function createApi(
  fetcher: typeof fetch = fetch,
  workspace: () => string | undefined = () => undefined,
  unavailable: (id: string) => boolean = () => false,
): Api {
  return async (route, input = {}) => {
    // The body goes out as its schema leaves it (an email trimmed and in
    // lower case), and one the server would refuse is not sent at all.
    const { body: schema } = route.schema;
    const sent = schema?.safeParse(input.body);
    if (schema && sent && !sent.success) {
      throw new ApiError(0, INVALID, {
        issues: validationIssues("body", schema, input.body),
      });
    }
    const hasBody = sent !== undefined;
    const address = addressOf(route, input as RouteInput<never>);
    const named = input.workspace === undefined ? workspace() : input.workspace;
    let response: Response;
    let text: string;
    try {
      response = await fetcher(address, {
        method: route.method,
        credentials: "same-origin",
        headers: {
          accept: "application/json",
          ...(hasBody ? { "content-type": "application/json" } : {}),
          ...(named ? { [WORKSPACE_HEADER]: named } : {}),
        },
        ...(hasBody ? { body: JSON.stringify(sent.data) } : {}),
      });
      text = await response.text();
    } catch {
      throw new ApiError(0, UNREACHABLE);
    }
    const body = text === "" ? undefined : parse(text);
    const requestId = response.headers.get(REQUEST_ID_HEADER) ?? undefined;
    if (!response.ok) {
      const refused = refusal(response.status, body);
      if (requestId) refused.requestId = requestId;
      if (
        refused.code === WORKSPACE_UNAVAILABLE &&
        input.workspace === undefined &&
        named &&
        unavailable(named)
      ) {
        return new Promise<never>(() => {});
      }
      throw refused;
    }
    const checked = route.schema.response[response.status]?.safeParse(body);
    if (!checked?.success) {
      const unexpected = new ApiError(response.status, UNEXPECTED);
      if (requestId) unexpected.requestId = requestId;
      throw unexpected;
    }
    return checked.data as RouteResponse<typeof route>;
  };
}
