import { Switch as SwitchPrimitive } from "@base-ui/react/switch";
import { cn } from "cn";

/*
 * An on/off control whose change takes effect at once. The track is 44px
 * wide and 24px high; the area that takes a press is 44px high all the
 * same. Name it with `aria-labelledby` or `aria-label`. One that is
 * `readOnly` can be reached and read, but not changed.
 */
function Switch({ className, ...props }: SwitchPrimitive.Root.Props) {
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      className={cn(
        "relative inline-flex block-6 inline-11 shrink-0 cursor-pointer items-center rounded-full bg-well p-0.5 inset-shadow-rim in-[[data-slot=card]:not([data-highlight])]:bg-card in-data-[surface=shell]:in-[[data-slot=card]:not([data-highlight])]:bg-well transition-colors duration-base ease-out after:absolute after:inset-x-0 after:-inset-y-2.5 data-checked:bg-primary data-readonly:cursor-default data-readonly:opacity-50 data-disabled:pointer-events-none data-disabled:opacity-50",
        className,
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        className="block-5 inline-5 rounded-full bg-muted-foreground transition-[margin,background-color] duration-base ease-out data-checked:ms-5 data-checked:bg-primary-foreground"
      />
    </SwitchPrimitive.Root>
  );
}

export { Switch };
