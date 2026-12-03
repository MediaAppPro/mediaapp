/** The PostgreSQL constraint a failed query broke, looking through wrappers. */
export function violatedConstraint(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; current && depth < 5; depth++) {
    if (typeof current === "object" && "constraint" in current) {
      const { constraint } = current as { constraint?: unknown };
      if (typeof constraint === "string") return constraint;
    }
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}
