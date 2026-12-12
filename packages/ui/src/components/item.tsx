import * as React from "react";
import { useRender } from "@base-ui/react/use-render";
import { cn } from "cn";

/**
 * A list of rows. On the shell colour (the small-screen layout) it is one
 * block in the sheet colour, the rows inside it.
 */
function ItemGroup({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="item-group"
      className={cn(
        "flex flex-col in-data-[surface=shell]:overflow-hidden in-data-[surface=shell]:rounded-group in-data-[surface=shell]:bg-card in-data-[surface=shell]:inset-shadow-rim",
        className,
      )}
      {...props}
    />
  );
}

/**
 * A row in a list. On hover it takes the tint (the sheet colour on a card)
 * and the hairlines above and below it fade out; they come back a moment
 * late, so moving the pointer down a list does not flicker. Pass `render` to
 * make the row a link.
 */
function Item({
  className,
  render,
  ...props
}: useRender.ComponentProps<"div">) {
  return useRender({
    defaultTagName: "div",
    render,
    props: {
      ...props,
      "data-slot": "item",
      className: cn(
        "group/item relative flex min-block-17 items-center gap-3 rounded-xl px-3 py-2.5 transition-colors duration-base ease-out hover:bg-tint in-data-[slot=card]:hover:bg-card in-data-[surface=shell]:rounded-none in-data-[surface=shell]:px-3.5 [a&]:active:bg-tint [button&]:active:bg-tint",
        "before:absolute before:inset-x-3 before:inset-bs-0 before:block-px before:bg-border before:transition-opacity before:delay-150 before:duration-base before:ease-out first:before:hidden hover:before:opacity-0 hover:before:delay-0 [[data-slot=item]:hover+&]:before:opacity-0 [[data-slot=item]:hover+&]:before:delay-0",
        className,
      ),
    },
  });
}

function ItemContent({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="item-content"
      className={cn("flex min-inline-0 flex-1 flex-col", className)}
      {...props}
    />
  );
}

function ItemTitle({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="item-title"
      className={cn("truncate text-sm font-semibold", className)}
      {...props}
    />
  );
}

function ItemDescription({ className, ...props }: React.ComponentProps<"p">) {
  return (
    <p
      data-slot="item-description"
      className={cn(
        "truncate text-xs text-muted-foreground max-lg:type-secondary",
        className,
      )}
      {...props}
    />
  );
}

export { Item, ItemContent, ItemDescription, ItemGroup, ItemTitle };
