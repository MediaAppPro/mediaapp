import * as React from "react";
import { cn } from "cn";

import { isEmpty } from "../lib/nodes.ts";

/**
 * The top of a page on the sheet: its title, an optional line under it, and
 * the page's actions as children. Every page starts with one, so the app's
 * pages and a module's look the same.
 */
function PageHeader({
  title,
  description,
  className,
  children,
  ...props
}: Omit<React.ComponentProps<"header">, "title"> & {
  /** Already translated. */
  title: React.ReactNode;
  /** Already translated. */
  description?: React.ReactNode;
}) {
  return (
    <header
      data-slot="page-header"
      className={cn(
        "flex flex-wrap items-center justify-between gap-x-6 gap-y-3",
        className,
      )}
      {...props}
    >
      <div className="flex min-inline-0 flex-col gap-0.5">
        <h1 className="type-title">{title}</h1>
        {isEmpty(description) ? null : (
          <p className="text-sm text-muted-foreground">{description}</p>
        )}
      </div>
      {isEmpty(children) ? null : (
        <div
          data-slot="page-header-actions"
          className="flex flex-wrap items-center gap-2"
        >
          {children}
        </div>
      )}
    </header>
  );
}

export { PageHeader };
