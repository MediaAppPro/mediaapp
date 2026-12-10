import type * as z from "zod";

/**
 * The schemas of one HTTP route. Request parts are refused when they carry
 * unknown fields (strict objects); responses send only the fields listed.
 */
export interface RouteSchema {
  body?: z.ZodType;
  querystring?: z.ZodType;
  params?: z.ZodType;
  response: Record<number, z.ZodType>;
}

export interface RouteDefinition {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  url: string;
  schema: RouteSchema;
}

/** What a client sends as a route's body, before the schema trims it. */
export type RouteBody<R extends RouteDefinition> = R["schema"] extends {
  body: z.ZodType;
}
  ? z.input<R["schema"]["body"]>
  : undefined;

/** What a client sends as a route's query string. */
export type RouteQuery<R extends RouteDefinition> = R["schema"] extends {
  querystring: z.ZodType;
}
  ? z.input<R["schema"]["querystring"]>
  : undefined;

/** The values for the `:name` parts of a route's address. */
export type RouteParams<R extends RouteDefinition> = R["schema"] extends {
  params: z.ZodType;
}
  ? z.input<R["schema"]["params"]>
  : undefined;

/** What a route answers with when it succeeds. */
export type RouteResponse<R extends RouteDefinition> = z.output<
  R["schema"]["response"][keyof R["schema"]["response"]]
>;

const allRoutes: RouteDefinition[] = [];

/**
 * Declares a group of routes, keeping each one's exact schema types so the
 * API gets typed requests and responses.
 */
export function defineRoutes<const T extends Record<string, RouteDefinition>>(
  routes: T,
): T {
  allRoutes.push(...Object.values(routes));
  return routes;
}

/** Every route declared with `defineRoutes`, for checks that cover them all. */
export function declaredRoutes(): readonly RouteDefinition[] {
  return allRoutes;
}
