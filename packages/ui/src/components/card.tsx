import * as React from "react";
import { cn } from "cn";

/**
 * A well-coloured surface on the sheet. On the shell colour (the
 * small-screen layout) it takes the sheet colour instead.
 *
 * `interactive` is for a card that is clickable as a whole: it rises 2px and
 * gains the lift shadow on hover. Put one link or button inside it and
 * stretch that over the card (`after:absolute after:inset-0`).
 *
 * `highlight` fills the card with the accent colour. A screen has at most
 * one: the thing that matters most now.
 */
function Card({
  className,
  interactive = false,
  highlight = false,
  ...props
}: React.ComponentProps<"div"> & {
  interactive?: boolean;
  highlight?: boolean;
}) {
  return (
    <div
      data-slot="card"
      data-highlight={highlight ? "" : undefined}
      className={cn(
        "flex flex-col gap-4 rounded-2xl bg-well p-4 text-card-foreground inset-shadow-rim data-highlight:bg-accent data-highlight:text-accent-foreground in-data-[surface=shell]:not-data-highlight:bg-card",
        interactive &&
          "relative transition-[translate,box-shadow] duration-base ease-out hover:-translate-y-0.5 hover:shadow-lift",
        className,
      )}
      {...props}
    />
  );
}

function CardHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-header"
      className={cn(
        "flex flex-wrap items-center justify-between gap-2",
        className,
      )}
      {...props}
    />
  );
}

function CardTitle({ className, ...props }: React.ComponentProps<"h2">) {
  return (
    <h2
      data-slot="card-title"
      className={cn("text-base font-semibold", className)}
      {...props}
    />
  );
}

function CardDescription({ className, ...props }: React.ComponentProps<"p">) {
  return (
    <p
      data-slot="card-description"
      className={cn(
        "text-sm text-muted-foreground in-data-highlight:text-current in-data-highlight:opacity-85",
        className,
      )}
      {...props}
    />
  );
}

function CardContent({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="card-content" className={cn(className)} {...props} />;
}

function CardFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-footer"
      className={cn("flex items-center justify-between gap-2", className)}
      {...props}
    />
  );
}

export {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
};
