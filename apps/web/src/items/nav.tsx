import { useSmallScreen } from "@mediaapp/ui";
import type { ReactNode } from "react";

/**
 * The top of the list, the Programmes view and the Trash: the title with the
 * actions, or, below 1024px, the title and then the actions, with the way
 * between the views (shell/page-frame.tsx) in between.
 */
export function ItemsHeader(props: {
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

/**
 * A title someone wrote, as a page's title: in its own direction, starting
 * where the page's lines start. Below 1024px the header keeps it to one
 * line, cut at its own end.
 */
export function WrittenTitle({ text }: { text: string }) {
  const small = useSmallScreen();
  if (!small) return <bdi>{text}</bdi>;
  return (
    <span className="flex">
      <bdi className="min-inline-0 truncate">{text}</bdi>
    </span>
  );
}
