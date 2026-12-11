import type { ReactNode } from "react";

/**
 * Whether a node draws nothing: React renders nothing for `undefined`,
 * `null` and the booleans, which is what `{shown ? <Button /> : null}` and
 * `{shown && <Button />}` give when the condition does not hold.
 */
export function isEmpty(node: ReactNode): boolean {
  return node === undefined || node === null || typeof node === "boolean";
}
