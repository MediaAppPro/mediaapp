import * as React from "react";
import { Input as InputPrimitive } from "@base-ui/react/input";
import { cn } from "cn";

/*
 * A pill on the well colour (on a card, the sheet colour, as a button there),
 * 44px high like every control. Below 1024px its
 * text is 16px: with less, iOS zooms the page into the field on focus. Focus draws the
 * theme's accent outline; a refused value draws the outline in the
 * destructive colour while the field does not have focus, so focus looks the
 * same on every control. Inside a `Field` it takes its label, description
 * and error from the field.
 */
function Input({ className, type, ...props }: React.ComponentProps<"input">) {
  return (
    <InputPrimitive
      type={type}
      data-slot="input"
      className={cn(
        "block-11 inline-full min-inline-0 rounded-full bg-well px-4 text-sm inset-shadow-rim in-[[data-slot=card]:not([data-highlight])]:bg-card in-data-[surface=shell]:in-[[data-slot=card]:not([data-highlight])]:bg-well max-lg:block-12 max-lg:text-base transition-colors duration-base ease-out placeholder:text-muted-foreground disabled:pointer-events-none disabled:opacity-50 aria-invalid:outline-2 aria-invalid:outline-offset-2 aria-invalid:not-focus-visible:outline-destructive data-invalid:outline-2 data-invalid:outline-offset-2 data-invalid:not-focus-visible:outline-destructive",
        className,
      )}
      {...props}
    />
  );
}

export { Input };
