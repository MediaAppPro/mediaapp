import type { ValidationIssue } from "@mediaapp/shared";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  Input,
  PasswordInput,
} from "@mediaapp/ui";
import type { AnyFieldApi } from "@tanstack/react-form";
import type { ComponentProps, FocusEvent } from "react";
import { useTranslation } from "react-i18next";
import { type IssueRules, issueMessage } from "../explain.ts";

/**
 * One text field of a TanStack form: its label, the control, a description
 * and why its value was refused. The form's validator answers with the
 * issue (`checkForm`); `error` is a sentence the server's answer adds.
 */
export function TextField({
  field,
  label,
  description,
  rules,
  error,
  password = false,
  onValue,
  ...input
}: {
  field: AnyFieldApi;
  label: string;
  description?: string;
  /** This field's own sentences for an issue, such as its format rule. */
  rules?: IssueRules;
  error?: string | undefined;
  /** A password field, with the button that shows what was typed. */
  password?: boolean;
  /** Called with each value typed, after the form has it. */
  onValue?: (value: string) => void;
} & Omit<
  ComponentProps<"input">,
  "name" | "value" | "onChange" | "type" | "dir"
> & { type?: "text" | "email"; dir?: "ltr" }) {
  const { t } = useTranslation();
  const issue = field.state.meta.errors[0] as ValidationIssue | undefined;
  const message = issue ? issueMessage(t, issue, rules) : error;
  const { type, dir, onBlur, ...shared } = input;
  const control = {
    ...shared,
    value: field.state.value as string,
    onChange: (event: { target: { value: string } }) => {
      field.handleChange(event.target.value);
      onValue?.(event.target.value);
    },
    onBlur: (event: FocusEvent<HTMLInputElement>) => {
      field.handleBlur();
      onBlur?.(event);
    },
  };
  return (
    <Field name={field.name} invalid={message !== undefined}>
      <FieldLabel>{label}</FieldLabel>
      {password ? (
        <PasswordInput {...control} />
      ) : (
        <Input type={type ?? "text"} {...(dir ? { dir } : {})} {...control} />
      )}
      {description ? <FieldDescription>{description}</FieldDescription> : null}
      {/* The server's sentence arrives after the form was sent, and is read
          out as it appears; the form's own come with the focus it moves. */}
      {message ? (
        <FieldError {...(issue ? {} : { role: "alert" })}>{message}</FieldError>
      ) : null}
    </Field>
  );
}

/**
 * Moves focus to the first field the form refused, in the order the fields
 * are shown. Controls are found by name, as the form element lists them.
 */
export function focusFirstRefused(
  element: HTMLFormElement | null,
  form: { getFieldMeta: (name: never) => { errors: unknown[] } | undefined },
  names: readonly string[],
): void {
  const refused = names.find(
    (name) => (form.getFieldMeta(name as never)?.errors.length ?? 0) > 0,
  );
  if (refused !== undefined) focusField(element, refused);
}

/** Moves focus to the control with this name. */
export function focusField(element: HTMLFormElement | null, name: string) {
  const control = element?.elements.namedItem(name);
  if (control instanceof HTMLElement) control.focus();
}
