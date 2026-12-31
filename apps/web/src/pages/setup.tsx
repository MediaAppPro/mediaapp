import { accountRoutes, password, slug } from "@mediaapp/shared";
import { Button, FieldGroup } from "@mediaapp/ui";
import { useForm } from "@tanstack/react-form";
import { type ReactNode, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ApiError } from "../api.ts";
import { checkForm, errorMessage } from "../explain.ts";
import { type SetupInput, setupPreferences, setupRequest } from "../session.ts";
import { deviceTimeZone } from "../time-zone.ts";
import { EntryPage, Failure } from "./entry.tsx";
import { TextField, focusField, focusFirstRefused } from "./text-field.tsx";

const TOKEN_INVALID = "error.setup.token_invalid";
const COMPLETED = "error.setup.completed";

/** The fields in the order they are shown. */
const FIELDS = [
  "token",
  "name",
  "email",
  "password",
  "organization.name",
  "organization.slug",
] as const;

/** The longest short name, as the request's schema allows it. */
const SLUG_MAX = slug.maxLength ?? Infinity;

/** The shortest password, as the request's schema allows it. */
const PASSWORD_MIN = password.minLength ?? 0;

/**
 * Latin letters that no decomposition takes apart, written as the letters
 * people type in their place.
 */
const SPELLED: Readonly<Record<string, string>> = {
  æ: "ae",
  đ: "d",
  ð: "d",
  ħ: "h",
  ı: "i",
  ł: "l",
  ø: "o",
  œ: "oe",
  ß: "ss",
  þ: "th",
};

/**
 * A short name to suggest for an organization's name: lower-case letters,
 * digits and single hyphens. A name with none of those, such as one written
 * in Arabic, suggests nothing and the short name is typed by hand.
 */
export function suggestSlug(name: string): string {
  return (
    name
      .normalize("NFKD")
      // The accents a decomposition leaves (combining diacritical marks).
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/[æđðħıłøœßþ]/g, (letter) => SPELLED[letter] ?? letter)
      .replace(/[^a-z0-9]+/g, "-")
      .slice(0, SLUG_MAX)
      .replace(/^-+|-+$/g, "")
  );
}

function Group(props: { title: string; children: ReactNode }) {
  return (
    <fieldset className="flex flex-col gap-4">
      <legend className="pbe-4 text-base font-semibold">{props.title}</legend>
      {props.children}
    </fieldset>
  );
}

/**
 * First-run setup: shown while the installation has no account. The setup
 * token from the API's log proves access to the server; with it the form
 * creates the owner and the first organization, and the app opens.
 */
export function Setup(props: {
  onSetUp: (input: SetupInput) => Promise<void>;
  /** Leaves for the sign-in page, when setup was finished elsewhere. */
  onSignIn: () => void;
}) {
  const { t, i18n } = useTranslation();
  const [failure, setFailure] = useState<unknown>(null);
  const element = useRef<HTMLFormElement>(null);
  // The short name follows the organization's name until it is edited.
  const slugEdited = useRef(false);
  const code = failure instanceof ApiError ? failure.code : null;
  const form = useForm({
    defaultValues: {
      token: "",
      name: "",
      email: "",
      password: "",
      organization: { name: "", slug: "" },
    },
    validators: {
      // The same schema the request is checked against.
      onSubmit: ({ value }) =>
        checkForm(accountRoutes.setup.schema.body, setupRequest(value)),
    },
    onSubmitInvalid: ({ formApi }) =>
      focusFirstRefused(element.current, formApi, FIELDS),
    onSubmit: async ({ value }) => {
      setFailure(null);
      try {
        // The organization starts in the owner's language and time zone.
        await props.onSetUp({
          ...value,
          ...setupPreferences(i18n.language, deviceTimeZone()),
        });
      } catch (error) {
        setFailure(error);
        if (error instanceof ApiError && error.code === TOKEN_INVALID) {
          focusField(element.current, "token");
        }
      }
    },
  });

  return (
    <EntryPage
      title={t("app.setup.title")}
      description={t("app.setup.description")}
    >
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
          <form.Field name="token">
            {(field) => (
              <TextField
                field={field}
                label={t("app.setup.token")}
                description={t("app.setup.token.help")}
                error={
                  code === TOKEN_INVALID ? errorMessage(t, failure) : undefined
                }
                onValue={() => {
                  if (code === TOKEN_INVALID) setFailure(null);
                }}
                dir="ltr"
                autoComplete="off"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                autoFocus
              />
            )}
          </form.Field>
        </FieldGroup>
        <Group title={t("app.setup.account")}>
          <form.Field name="name">
            {(field) => (
              <TextField
                field={field}
                label={t("app.setup.name")}
                autoComplete="name"
              />
            )}
          </form.Field>
          <form.Field name="email">
            {(field) => (
              <TextField
                field={field}
                label={t("app.setup.email")}
                type="email"
                dir="ltr"
                autoComplete="username"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
              />
            )}
          </form.Field>
          <form.Field name="password">
            {(field) => (
              <TextField
                field={field}
                label={t("app.setup.password")}
                description={t("app.setup.password.help", {
                  count: PASSWORD_MIN,
                })}
                password
                autoComplete="new-password"
              />
            )}
          </form.Field>
        </Group>
        <Group title={t("app.setup.organization")}>
          <form.Field name="organization.name">
            {(field) => (
              <TextField
                field={field}
                label={t("app.setup.organization.name")}
                autoComplete="organization"
                onValue={(value) => {
                  if (!slugEdited.current) {
                    form.setFieldValue("organization.slug", suggestSlug(value));
                  }
                }}
              />
            )}
          </form.Field>
          <form.Field name="organization.slug">
            {(field) => (
              <TextField
                field={field}
                label={t("app.setup.slug")}
                description={t("app.setup.slug.help")}
                rules={{ invalid_format: "app.setup.slug.rule" }}
                onValue={(value) => {
                  // Emptied again, it goes back to following the name.
                  slugEdited.current = value !== "";
                }}
                onBlur={() => {
                  // Left empty, it shows the suggestion again: not while it
                  // is typed in, where it would come back under each key.
                  if (field.state.value === "") {
                    form.setFieldValue(
                      "organization.slug",
                      suggestSlug(form.getFieldValue("organization.name")),
                    );
                  }
                }}
                dir="ltr"
                autoComplete="off"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
              />
            )}
          </form.Field>
        </Group>
        {failure && code !== TOKEN_INVALID ? (
          <Failure>{errorMessage(t, failure)}</Failure>
        ) : null}
        {code === COMPLETED ? (
          <Button type="button" onClick={props.onSignIn}>
            {t("app.setup.sign_in")}
          </Button>
        ) : (
          <form.Subscribe selector={(state) => state.isSubmitting}>
            {(submitting) => (
              <Button
                type="submit"
                disabled={submitting}
                aria-busy={submitting}
                // Pressed with the short name empty, it leaves the focus in
                // the form: leaving the field would fill the suggestion in,
                // and send a short name the person took out and never saw.
                onMouseDown={(event) => {
                  if (form.getFieldValue("organization.slug") === "") {
                    event.preventDefault();
                  }
                }}
              >
                {t(submitting ? "app.setup.submitting" : "app.setup.submit")}
              </Button>
            )}
          </form.Subscribe>
        )}
      </form>
    </EntryPage>
  );
}
