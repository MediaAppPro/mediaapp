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
