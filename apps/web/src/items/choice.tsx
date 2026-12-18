// A choice of one from a list (a type, a programme, a kind), as a pill that
// names what is chosen and opens the list as a menu, or below 1024px as a
// bottom sheet.
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@mediaapp/ui";
import { ChevronDownIcon } from "lucide-react";

/** The value that stands for "none" or "any". */
export const NONE = "";

export interface ChoiceOption {
  value: string;
  label: string;
}

export function Choice(props: {
  /** What is chosen, such as "Type". */
  label: string;
  /** The current value; `NONE` for the first option. */
  value: string;
  /**
   * The first option: "Any type", "No programme". Without it, one of
   * `options` is always chosen.
   */
  none?: string;
  options: readonly ChoiceOption[];
  disabled?: boolean;
  /** Names the choice for the layout page, which opens it. */
  hook?: string;
  onChange: (value: string) => void;
}) {
  const current = props.options.find((option) => option.value === props.value);
  const shown = current?.label ?? props.none ?? "";
  const options =
    props.none === undefined
      ? props.options
      : [{ value: NONE, label: props.none }, ...props.options];
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="secondary"
            disabled={props.disabled ?? false}
            aria-label={`${props.label}: ${shown}`}
            {...(props.hook ? { "data-choice": props.hook } : {})}
            className="max-inline-full"
          />
        }
      >
        <span className="text-muted-foreground">{props.label}</span>
        <bdi className="min-inline-0 truncate">{shown}</bdi>
        <ChevronDownIcon aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-block-96">
        <DropdownMenuGroup>
          <DropdownMenuLabel>{props.label}</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={props.value}
            onValueChange={(value) => {
              if (value !== props.value) props.onChange(value as string);
            }}
          >
            {options.map((option) => (
              <DropdownMenuRadioItem
                key={option.value}
                value={option.value}
                closeOnClick
              >
                <bdi className="truncate">{option.label}</bdi>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
