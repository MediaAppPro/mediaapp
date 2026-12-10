import { sessionRoutes } from "@mediaapp/shared";
import { Button, FieldGroup } from "@mediaapp/ui";
import { useForm } from "@tanstack/react-form";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ApiError } from "../api.ts";
import { checkForm, errorMessage } from "../explain.ts";
import type { Credentials } from "../session.ts";
import { EntryPage, Failure } from "./entry.tsx";
import { TextField, focusField, focusFirstRefused } from "./text-field.tsx";

const INVALID_CREDENTIALS = "error.auth.invalid_credentials";

/**
 * The sign-in page: email and password on one page, so a password manager
 * fills both. `onSignIn` rejects with what the server answered; the page
 * says it in the language shown.
 */
export function SignIn(props: {
  onSignIn: (credentials: Credentials) => Promise<void>;
  /** An error code to open with, when a step before led here. */
  reason?: string | undefined;
}) {
  const { t } = useTranslation();
  const [failure, setFailure] = useState<unknown>(() =>
    props.reason ? new ApiError(0, props.reason) : null,
  );
  const element = useRef<HTMLFormElement>(null);
  const form = useForm({
    defaultValues: { email: "", password: "" },
    validators: {
      // The same schema the request is checked against.
      onSubmit: ({ value }) =>
        checkForm(sessionRoutes.signIn.schema.body, value),
    },
    onSubmitInvalid: ({ formApi }) =>
      focusFirstRefused(element.current, formApi, ["email", "password"]),
    onSubmit: async ({ value, formApi }) => {
      setFailure(null);
      try {
        await props.onSignIn(value);
      } catch (error) {
        setFailure(error);
        if (error instanceof ApiError && error.code === INVALID_CREDENTIALS) {
          // The email stays; the password is typed again.
          formApi.setFieldValue("password", "");
          focusField(element.current, "password");
        }
      }
    },
  });

  return (
    <EntryPage title={t("app.sign_in.title")}>
      <form
        ref={element}
        noValidate
        className="flex flex-col gap-6"
        onSubmit={(event) => {
          event.preventDefault();
          void form.handleSubmit();
        }}
      >
        <FieldGroup>
          <form.Field name="email">
            {(field) => (
              <TextField
                field={field}
                label={t("app.sign_in.email")}
                type="email"
                // An address is written left to right in every language.
                dir="ltr"
                autoComplete="username"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                autoFocus
              />
            )}
          </form.Field>
          <form.Field name="password">
            {(field) => (
              <TextField
                field={field}
                label={t("app.sign_in.password")}
                password
                autoComplete="current-password"
              />
            )}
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
