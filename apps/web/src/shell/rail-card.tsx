import { HoverCardContent, IconChip } from "@mediaapp/ui";
import type { ReactNode } from "react";

/**
 * What a rail item's card says (#151): its icon, its name and a line on what
 * it is for. A module that gives no description shows the first two.
 */
export function RailCard(props: {
  icon: ReactNode;
  title: string;
  description?: string | undefined;
}) {
  return (
    <HoverCardContent
      side="inline-end"
      sideOffset={12}
      className="flex items-center gap-3 pe-4"
    >
      <IconChip aria-hidden="true" className="bg-well">
        {props.icon}
      </IconChip>
      <div className="flex min-inline-0 flex-col gap-0.5">
        <span className="font-semibold">{props.title}</span>
        {props.description ? (
          <span className="text-xs text-muted-foreground">
            {props.description}
          </span>
        ) : null}
      </div>
    </HoverCardContent>
  );
}
