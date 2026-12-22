import {
  HoverCard,
  HoverCardTrigger,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@mediaapp/ui";
import type { ReactElement, ReactNode, Ref } from "react";

/**
 * A rail button that opens a menu or a panel, with its tooltip. While what
 * it opens is open the tooltip does not show, so it never covers it.
 *
 * The button grows under the pointer. What it opens is placed against
 * `anchor`, the box around the button, which keeps its size: placed against
 * the button, it would move with every hover.
 */
export function RailTrigger(props: {
  open: boolean;
  label: ReactNode;
  anchor: Ref<HTMLSpanElement>;
  /** The menu's or the panel's trigger. */
  render: ReactElement;
  children: ReactNode;
}) {
  return (
    <Tooltip disabled={props.open}>
      <span ref={props.anchor} className="flex">
        <TooltipTrigger render={props.render}>{props.children}</TooltipTrigger>
      </span>
      <TooltipContent side="inline-end">{props.label}</TooltipContent>
    </Tooltip>
  );
}

/**
 * The same for a destination of the rail that opens a panel: a card says
 * what it is, as for the links, and does not show while the panel is open.
 */
export function RailCardTrigger(props: {
  open: boolean;
  anchor: Ref<HTMLSpanElement>;
  /** The panel's trigger. */
  render: ReactElement;
  /** The `RailCard`. */
  card: ReactNode;
  children: ReactNode;
}) {
  return (
    <HoverCard disabled={props.open}>
      <span ref={props.anchor} className="flex">
        <HoverCardTrigger render={props.render}>
          {props.children}
        </HoverCardTrigger>
      </span>
      {props.card}
    </HoverCard>
  );
}
