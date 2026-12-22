import { useSmallScreen } from "@mediaapp/ui";
import type { ReactNode } from "react";

/**
 * The top of a settings page: its title with the page's actions, or, below
 * 1024px, the title and then the actions, with the way between the pages
 * (shell/page-frame.tsx) in between.
 */
export function SettingsHeader(props: {
  header: (actions: ReactNode) => ReactNode;
  actions?: ReactNode;
}) {
  const small = useSmallScreen();
  if (!small) return props.header(props.actions);
  return (
    <>
      {props.header(null)}
      {props.actions ? (
        <div className="flex flex-col gap-2">{props.actions}</div>
      ) : null}
    </>
  );
}
