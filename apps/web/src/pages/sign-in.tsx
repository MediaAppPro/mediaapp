import { type ValidationIssue, sessionRoutes } from "@mediaapp/shared";
import {
  Button,
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
  Input,
  PasswordInput,
} from "@mediaapp/ui";
import { useForm } from "@tanstack/react-form";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ApiError } from "../api.ts";
import { checkForm, errorMessage, issueMessage } from "../explain.ts";
import type { Credentials } from "../session.ts";
import { EntryPage, Failure } from "./entry.tsx";

const INVALID_CREDENTIALS = "error.auth.invalid_credentials";

/**
 * The sign-in page: email and password on one page, so a password manager
 * fills both. `onSignIn` rejects with what the server answered; the page
 * says it in the language shown.
 */
export function SignIn(props: {
  onSignIn: (credentials: Credentials) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [failure, setFailure] = useState<unknown>(null);
  const email = useRef<HTMLInputElement>(null);
  const password = useRef<HTMLInputElement>(null);
  const form = useForm({
    defaultValues: { email: "", password: "" },
    validators: {
      // The same schema the request is checked against.
      onSubmit: ({ value }) =>
        checkForm(sessionRoutes.signIn.schema.body, value),
    },
    onSubmitInvalid: ({ formApi }) => {
      // To the first field that was refused.
      const first = formApi.getFieldMeta("email")?.errors.length
        ? email
        : password;
      first.current?.focus();
    },
    onSubmit: async ({ value, formApi }) => {
      setFailure(null);
      try {
        await props.onSignIn(value);
      } catch (error) {
        setFailure(error);
        if (error instanceof ApiError && error.code === INVALID_CREDENTIALS) {
          // The email stays; the password is typed again.
          formApi.setFieldValue("password", "");
          password.current?.focus();
        }
      }
    },
  });
  const issueOf = (errors: readonly unknown[]) =>
    errors[0] as ValidationIssue | undefined;

  return (
    <EntryPage title={t("app.sign_in.title")}>
      <form
        noValidate
        className="flex flex-col gap-6"
        onSubmit={(event) => {
          event.preventDefault();
          void form.handleSubmit();
        }}
      >
        <FieldGroup>
          <form.Field name="email">
            {(field) => {
              const issue = issueOf(field.state.meta.errors);
              return (
                <Field name={field.name} invalid={issue !== undefined}>
                  <FieldLabel>{t("app.sign_in.email")}</FieldLabel>
                  <Input
                    ref={email}
                    type="email"
                    // An address is written left to right in every language.
                    dir="ltr"
                    autoComplete="username"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    autoFocus
                    value={field.state.value}
                    onChange={(event) => field.handleChange(event.target.value)}
                    onBlur={field.handleBlur}
                  />
                  {issue ? (
                    <FieldError>{issueMessage(t, issue)}</FieldError>
                  ) : null}
                </Field>
              );
            }}
          </form.Field>
          <form.Field name="password">
            {(field) => {
              const issue = issueOf(field.state.meta.errors);
              return (
                <Field name={field.name} invalid={issue !== undefined}>
                  <FieldLabel>{t("app.sign_in.password")}</FieldLabel>
                  <PasswordInput
                    ref={password}
                    autoComplete="current-password"
                    value={field.state.value}
                    onChange={(event) => field.handleChange(event.target.value)}
                    onBlur={field.handleBlur}
                  />
                  {issue ? (
                    <FieldError>{issueMessage(t, issue)}</FieldError>
                  ) : null}
                </Field>
              );
            }}
          </form.Field>
        </FieldGroup>
        {failure ? <Failure>{errorMessage(t, failure)}</Failure> : null}
        <form.Subscribe selector={(state) => state.isSubmitting}>
          {(submitting) => (
            <Button type="submit" disabled={submitting} aria-busy={submitting}>
              {t(submitting ? "app.sign_in.submitting" : "app.sign_in.submit")}
            </Button>
          )}
        </form.Subscribe>
      </form>
      <p className="text-xs text-muted-foreground">{t("app.sign_in.help")}</p>
    </EntryPage>
  );
}
