import * as React from "react";
import { cn } from "cn";

/*
 * A text of a few lines: the well colour and focus outline of `Input`, with
 * a row's corners in place of a pill's. One line high when empty, as tall as
 * an `Input`, it grows with what is written. Below 1024px its text is 16px,
 * for the reason given in `Input`. A `Field` does not find it: name it with a
 * label of its own.
 */
function Textarea({ className, ...props }: React.ComponentProps<"textarea">) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        "field-sizing-content min-block-11 inline-full min-inline-0 resize-none rounded-xl bg-well px-4 py-3 text-sm inset-shadow-rim in-[[data-slot=card]:not([data-highlight])]:bg-card in-data-[surface=shell]:in-[[data-slot=card]:not([data-highlight])]:bg-well max-lg:min-block-12 max-lg:text-base transition-colors duration-base ease-out placeholder:text-muted-foreground disabled:pointer-events-none disabled:opacity-50 aria-invalid:outline-2 aria-invalid:outline-offset-2 aria-invalid:not-focus-visible:outline-destructive",
        className,
      )}
      {...props}
    />
  );
}

export { Textarea };
