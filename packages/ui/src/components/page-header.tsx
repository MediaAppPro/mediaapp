import * as React from "react";
import { cn } from "cn";

import { isEmpty } from "../lib/nodes.ts";
import { useSmallScreen } from "../lib/screen.ts";
import { Logo } from "./logo.tsx";

/**
 * A small line the app shows above every page's title below 1024px, such
 * as the name of the workspace a page belongs to. A page does not set it.
 */
const PageHeaderLabel = React.createContext<React.ReactNode>(null);

/**
 * The top of a page on the sheet: its title, an optional line under it, and
 * the page's actions as children. Every page starts with one, so the app's
 * pages and a module's look the same.
 *
 * Below 1024px it is one row: the logo tile, the title and one muted line
 * under it. The actions go under that row, full width, the main one first
 * (ui-direction-f-small-screens.md, section 2).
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
  const small = useSmallScreen();
  const label = React.useContext(PageHeaderLabel);
  if (small) {
    return (
      <>
        <header
          data-slot="page-header"
          className={cn("flex min-inline-0 items-center gap-3", className)}
          {...props}
        >
          <span className="flex block-11 inline-11 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground">
            <Logo />
          </span>
          <div className="flex min-inline-0 flex-1 flex-col">
            {isEmpty(label) ? null : label}
            <h1 className="truncate type-title">{title}</h1>
            {isEmpty(description) ? null : (
              <p className="truncate type-secondary text-muted-foreground">
                {description}
              </p>
            )}
          </div>
        </header>
        {isEmpty(children) ? null : (
          <div data-slot="page-header-actions" className="flex flex-col gap-2">
            {children}
          </div>
        )}
      </>
    );
  }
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

export { PageHeader, PageHeaderLabel };
