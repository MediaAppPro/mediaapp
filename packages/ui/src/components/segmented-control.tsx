import { Radio as RadioPrimitive } from "@base-ui/react/radio";
import { RadioGroup as RadioGroupPrimitive } from "@base-ui/react/radio-group";
import { cn } from "cn";

import {
  segmentHover,
  segmentIndicator,
  segmentItem,
  segmentTrack,
} from "./segment.ts";
import { HoverIndicator, SlidingIndicator } from "./sliding-indicator.tsx";

/**
 * A choice of one among a few, shown side by side: "Day / Week". It is a
 * radio group, so it needs a label (`aria-label` or `aria-labelledby`). For
 * switching between panels of content, use Tabs.
 */
function SegmentedControl({
  className,
  children,
  ...props
}: RadioGroupPrimitive.Props) {
  return (
    <RadioGroupPrimitive
      data-slot="segmented-control"
      className={cn(segmentTrack, className)}
      {...props}
    >
      {children}
      <HoverIndicator className={segmentHover} />
      <SlidingIndicator className={segmentIndicator} />
    </RadioGroupPrimitive>
  );
}

function SegmentedControlItem({
  className,
  ...props
}: RadioPrimitive.Root.Props) {
  return (
    <RadioPrimitive.Root
      data-slot="segmented-control-item"
      className={cn(segmentItem, "data-checked:text-foreground", className)}
      {...props}
    />
  );
}

export { SegmentedControl, SegmentedControlItem };
