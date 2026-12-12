import * as React from "react";
import { cn } from "cn";

import { isEmpty } from "../lib/nodes.ts";

/**
 * What a page shows where it has nothing to list yet: what belongs here, an
 * optional line on how it gets here or who can bring it, and the actions as
 * children. It stands in the place of the list, under the page's header, so
 * the app's pages and a module's say "nothing yet" the same way.
 */
function EmptyState({
  title,
  description,
  className,
  children,
  ...props
}: Omit<React.ComponentProps<"div">, "title"> & {
  /** Already translated. */
  title: React.ReactNode;
  /** Already translated. */
  description?: React.ReactNode;
}) {
  return (
    <div
      data-slot="empty-state"
      className={cn(
        "flex flex-col items-start gap-4 rounded-2xl bg-tint px-5 py-6 in-data-[surface=shell]:bg-card in-data-[surface=shell]:inset-shadow-rim",
        className,
      )}
      {...props}
    >
      <div className="flex flex-col gap-1">
        <h2 className="text-base font-semibold">{title}</h2>
        {isEmpty(description) ? null : (
          <p className="text-sm text-muted-foreground">{description}</p>
        )}
      </div>
      {isEmpty(children) ? null : (
        <div
          data-slot="empty-state-actions"
          className="flex flex-wrap items-center gap-2"
        >
          {children}
        </div>
      )}
    </div>
  );
}

export { EmptyState };
