import * as React from "react";
import { cn } from "cn";
import { CalendarIcon } from "lucide-react";

import { formatDay, useLocale } from "../lib/locale.ts";
import { Button } from "./button.tsx";
import { Calendar } from "./calendar.tsx";
import { Popover, PopoverContent, PopoverTrigger } from "./popover.tsx";

/**
 * A button that shows the chosen day and opens a calendar to change it. The
 * day is written, and the calendar drawn, in the language being shown.
 */
function DatePicker({
  value,
  onValueChange,
  placeholder,
  className,
  ...props
}: Omit<React.ComponentProps<typeof Button>, "value" | "children"> & {
  value: Date | undefined;
  onValueChange: (value: Date | undefined) => void;
  /** Shown while no day is chosen. Already translated. */
  placeholder: string;
}) {
  const locale = useLocale();
  const [open, setOpen] = React.useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            variant="secondary"
            data-slot="date-picker"
            data-empty={value === undefined}
            className={cn(
              "min-inline-56 justify-start data-[empty=true]:text-muted-foreground",
              className,
            )}
            {...props}
          />
        }
      >
        <CalendarIcon />
        {value ? formatDay(locale, value) : placeholder}
      </PopoverTrigger>
      {/* The calendar takes focus itself: the selected day, or today. */}
      <PopoverContent
        align="start"
        initialFocus={false}
        className="inline-auto p-0"
      >
        <Calendar
          autoFocus
          mode="single"
          selected={value}
          {...(value ? { defaultMonth: value } : {})}
          onSelect={(day) => {
            onValueChange(day);
            setOpen(false);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}

export { DatePicker };
