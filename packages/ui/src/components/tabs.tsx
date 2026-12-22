import { Tabs as TabsPrimitive } from "@base-ui/react/tabs";
import { cn } from "cn";

import {
  segmentHover,
  segmentIndicator,
  segmentItem,
  segmentTrack,
} from "./segment.ts";
import { HoverIndicator, SlidingIndicator } from "./sliding-indicator.tsx";

function Tabs({
  className,
  orientation = "horizontal",
  ...props
}: TabsPrimitive.Root.Props) {
  return (
    <TabsPrimitive.Root
      data-slot="tabs"
      orientation={orientation}
      className={cn(
        "group/tabs flex gap-4 data-horizontal:flex-col",
        className,
      )}
      {...props}
    />
  );
}

/** The track. Its indicator slides to the active tab. */
function TabsList({ className, children, ...props }: TabsPrimitive.List.Props) {
  return (
    <TabsPrimitive.List
      data-slot="tabs-list"
      className={cn(segmentTrack, className)}
      {...props}
    >
      {children}
      <HoverIndicator className={segmentHover} />
      <SlidingIndicator className={segmentIndicator} />
    </TabsPrimitive.List>
  );
}

function TabsTrigger({ className, ...props }: TabsPrimitive.Tab.Props) {
  return (
    <TabsPrimitive.Tab
      data-slot="tabs-trigger"
      className={cn(segmentItem, "data-active:text-foreground", className)}
      {...props}
    />
  );
}

function TabsContent({ className, ...props }: TabsPrimitive.Panel.Props) {
  return (
    <TabsPrimitive.Panel
      data-slot="tabs-content"
      className={cn(
        "flex-1 transition-opacity duration-fast ease-out starting:opacity-0",
        className,
      )}
      {...props}
    />
  );
}

export { Tabs, TabsContent, TabsList, TabsTrigger };
