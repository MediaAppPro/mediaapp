import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "cn";

/*
 * A tag. It is one step off the surface it sits on (well on the sheet, sheet
 * on a card) and one step darker while its row is hovered.
 */
const badgeVariants = cva(
  "inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium whitespace-nowrap",
  {
    variants: {
      variant: {
        default:
          "bg-well text-foreground transition-colors duration-base ease-out group-hover/item:bg-block in-data-[slot=card]:bg-card",
        // The "now" marker's label. The accent appears in very few places.
        accent: "bg-accent px-2 py-0.75 font-semibold text-accent-foreground",
      },
    },
    defaultVariants: { variant: "default" },
  },
);

function Badge({
  className,
  variant = "default",
  ...props
}: React.ComponentProps<"span"> & VariantProps<typeof badgeVariants>) {
  return (
    <span
      data-slot="badge"
      className={cn(badgeVariants({ variant }), className)}
      {...props}
    />
  );
}

export { Badge, badgeVariants };
