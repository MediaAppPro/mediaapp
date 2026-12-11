import * as React from "react";
import { Field as FieldPrimitive } from "@base-ui/react/field";
import { cn } from "cn";

/** Whether the field around a control is disabled. */
const FieldDisabled = React.createContext(false);

/**
 * Whether the `Field` around this component is disabled, for the parts of a
 * control that are not the control itself, such as a button inside it.
 */
function useFieldDisabled(): boolean {
  return React.useContext(FieldDisabled);
}

/**
 * One form control with its label, description and error. The parts find
 * each other: the label names the control, and the description and the error
 * are read with it. Set `invalid` when the form refuses the value.
 */
function Field({ className, ...props }: FieldPrimitive.Root.Props) {
  return (
    <FieldDisabled.Provider value={props.disabled ?? false}>
      <FieldPrimitive.Root
        data-slot="field"
        className={cn("flex flex-col gap-2", className)}
        {...props}
      />
    </FieldDisabled.Provider>
  );
}

function FieldLabel({ className, ...props }: FieldPrimitive.Label.Props) {
  return (
    <FieldPrimitive.Label
      data-slot="field-label"
      className={cn(
        "ps-4 text-sm font-medium data-disabled:opacity-50",
        className,
      )}
      {...props}
    />
  );
}

function FieldDescription({
  className,
  ...props
}: FieldPrimitive.Description.Props) {
  return (
    <FieldPrimitive.Description
      data-slot="field-description"
      className={cn("ps-4 text-xs text-muted-foreground", className)}
      {...props}
    />
  );
}

/**
 * Why the value was refused. The form decides when there is an error, so
 * this shows whenever it is rendered.
 */
function FieldError({
  className,
  match = true,
  ...props
}: FieldPrimitive.Error.Props) {
  return (
    <FieldPrimitive.Error
      data-slot="field-error"
      match={match}
      className={cn("ps-4 text-xs font-medium text-destructive", className)}
      {...props}
    />
  );
}

/** The fields of a form, one under another. */
function FieldGroup({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="field-group"
      className={cn("flex flex-col gap-4", className)}
      {...props}
    />
  );
}

export {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  useFieldDisabled,
};
