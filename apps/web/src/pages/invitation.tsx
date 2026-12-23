import {
  type SessionUser,
  accountRoutes,
  password,
  sessionRoutes,
} from "@mediaapp/shared";
import {
  Button,
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  Input,
} from "@mediaapp/ui";
import { useForm } from "@tanstack/react-form";
import { type ReactNode, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ApiError } from "../api.ts";
import { checkForm, errorMessage } from "../explain.ts";
import type { Credentials, Invitation, NewAccount } from "../session.ts";
import { EntryPage, Failure } from "./entry.tsx";
import { TextField, focusField, focusFirstRefused } from "./text-field.tsx";

const INVALID_CREDENTIALS = "error.auth.invalid_credentials";
const SIGN_IN_REQUIRED = "error.invitation.sign_in_required";

/** What a new account is checked against: the request's own name and password. */
const NEW_ACCOUNT = accountRoutes.acceptInvitation.schema.body
  .pick({ name: true, password: true })
  .required();

/** An address, kept in one piece and left to right inside Arabic text. */
function Address({ children }: { children: string }) {
  return <bdi className="font-medium text-foreground">{children}</bdi>;
}

/**
 * The invited address. It cannot be changed: the invitation works for this
 * address only. It is a field all the same, so a password manager stores
 * the password with it.
 */
function InvitedEmail({ email }: { email: string }) {
  const { t } = useTranslation();
  return (
    <Field>
      <FieldLabel>{t("app.invitation.email")}</FieldLabel>
      <Input
        type="email"
        name="email"
        dir="ltr"
        readOnly
        value={email}
        autoComplete="username"
        className="text-muted-foreground"
      />
      <FieldDescription>{t("app.invitation.email.help")}</FieldDescription>
    </Field>
  );
}

function Submit(props: { submitting: boolean; label: string }) {
  const { t } = useTranslation();
  return (
    <Button
      type="submit"
      disabled={props.submitting}
      aria-busy={props.submitting}
    >
      {props.submitting ? t("app.invitation.joining") : props.label}
    </Button>
  );
}

/** For someone new: a name and a password make the account. */
function JoinForm(props: {
  email: string;
  failure: ReactNode;
  onJoin: (account: NewAccount) => Promise<void>;
}) {
  const { t } = useTranslation();
  const element = useRef<HTMLFormElement>(null);
  const form = useForm({
    defaultValues: { name: "", password: "" },
    validators: {
      onSubmit: ({ value }) => checkForm(NEW_ACCOUNT, value),
    },
    onSubmitInvalid: ({ formApi }) =>
      focusFirstRefused(element.current, formApi, ["name", "password"]),
    onSubmit: ({ value }) => props.onJoin(value),
  });
  return (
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
        <InvitedEmail email={props.email} />
        <form.Field name="name">
          {(field) => (
            <TextField
              field={field}
              label={t("app.invitation.name")}
              autoComplete="name"
              autoFocus
            />
          )}
        </form.Field>
        <form.Field name="password">
          {(field) => (
            <TextField
              field={field}
              label={t("app.invitation.password")}
              description={t("app.invitation.password.help", {
                count: password.minLength ?? 0,
              })}
              password
              autoComplete="new-password"
            />
          )}
        </form.Field>
      </FieldGroup>
      {props.failure}
      <form.Subscribe selector={(state) => state.isSubmitting}>
        {(submitting) => (
          <Submit submitting={submitting} label={t("app.invitation.join")} />
        )}
      </form.Subscribe>
    </form>
  );
}

/** For someone who has an account with the invited address: its password. */
function SignInForm(props: {
  email: string;
  failure: ReactNode;
  onSignIn: (credentials: Credentials) => Promise<void>;
}) {
  const { t } = useTranslation();
  const { email } = props;
  const element = useRef<HTMLFormElement>(null);
  const form = useForm({
    defaultValues: { password: "" },
    validators: {
      onSubmit: ({ value }) =>
        checkForm(sessionRoutes.signIn.schema.body, { email, ...value }),
    },
    onSubmitInvalid: () => focusField(element.current, "password"),
    onSubmit: async ({ value, formApi }) => {
      try {
        await props.onSignIn({ email, ...value });
      } catch (error) {
        if (error instanceof ApiError && error.code === INVALID_CREDENTIALS) {
          formApi.setFieldValue("password", "");
          focusField(element.current, "password");
        }
      }
    },
  });
  return (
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
        <InvitedEmail email={email} />
        <form.Field name="password">
          {(field) => (
            <TextField
              field={field}
              label={t("app.invitation.password")}
              password
              autoComplete="current-password"
              autoFocus
            />
          )}
        </form.Field>
      </FieldGroup>
      {props.failure}
      <form.Subscribe selector={(state) => state.isSubmitting}>
        {(submitting) => (
          <Submit submitting={submitting} label={t("app.invitation.sign_in")} />
        )}
      </form.Subscribe>
    </form>
  );
}

/**
 * The invitation page without its link, as after a reload: the link was
 * taken out of the address when it was read, so it has to be opened again.
 */
export function InvitationReopen(props: { onLeave: () => void }) {
  const { t } = useTranslation();
  return (
    <EntryPage title={t("app.invitation.reopen.title")}>
      <p className="text-sm">{t("app.invitation.reopen")}</p>
      <Button variant="secondary" onClick={props.onLeave}>
        {t("app.invitation.leave")}
      </Button>
    </EntryPage>
  );
}

/**
 * The page an invitation link opens. It shows what is being joined, then
 * asks for the least it needs: a name and a password from someone new, the
 * password from someone who has an account, one press from someone signed
 * in. Each handler rejects with what the server answered.
 */
export function InvitationPage(props: {
  /** Null when the link is unknown, expired, used or replaced. */
  invitation: Invitation | null;
  /** Who is signed in, if anyone. */
  user: SessionUser | null;
  onJoin: (account: NewAccount) => Promise<void>;
  onSignIn: (credentials: Credentials) => Promise<void>;
  onAccept: () => Promise<void>;
  onSignOut: () => Promise<void>;
  /** Leaves for the app's first page. */
  onLeave: () => void;
}) {
  const { t } = useTranslation();
  const { invitation, user } = props;
  const [failure, setFailure] = useState<unknown>(null);
  // Someone signed in with the invited address has an account: once their
  // session ends here, the password is asked for, not a new account.
  const [hasAccount, setHasAccount] = useState(
    () =>
      user !== null &&
      invitation !== null &&
      user.email.toLowerCase() === invitation.email.toLowerCase(),
  );
  const [busy, setBusy] = useState(false);

  if (!invitation) {
    return (
      <EntryPage title={t("app.invitation.dead.title")}>
        <p className="text-sm">{t("app.invitation.dead")}</p>
        <Button onClick={props.onLeave}>{t("app.invitation.leave")}</Button>
      </EntryPage>
    );
  }

  /**
   * Runs a step and keeps what the server answered when it refuses. While it
   * runs nothing else can be pressed, so a refusal stays with its own form.
   */
  const attempt = async (step: () => Promise<void>) => {
    setFailure(null);
    setBusy(true);
    try {
      await step();
    } catch (error) {
      setFailure(error);
      // The address has an account: its password is asked for instead.
      if (error instanceof ApiError && error.code === SIGN_IN_REQUIRED) {
        setHasAccount(true);
      }
      throw error;
    } finally {
      setBusy(false);
    }
  };
  /** The same for a button, which has nothing to do with the refusal. */
  const press = (step: () => Promise<void>) => {
    attempt(step).catch(() => undefined);
  };
  const switchTo = (value: boolean) => {
    setFailure(null);
    setHasAccount(value);
  };
  const alert = failure ? <Failure>{errorMessage(t, failure)}</Failure> : null;

  let body: ReactNode;
  if (!user) {
    body = hasAccount ? (
      <>
        <SignInForm
          email={invitation.email}
          failure={alert}
          onSignIn={(credentials) => attempt(() => props.onSignIn(credentials))}
        />
        <Button variant="ghost" disabled={busy} onClick={() => switchTo(false)}>
          {t("app.invitation.no_account")}
        </Button>
      </>
    ) : (
      <>
        <JoinForm
          email={invitation.email}
          failure={alert}
          onJoin={(account) =>
            // The form has nothing to add to a refusal; the page shows it.
            attempt(() => props.onJoin(account)).catch(() => undefined)
          }
        />
        <Button variant="ghost" disabled={busy} onClick={() => switchTo(true)}>
          {t("app.invitation.have_account")}
        </Button>
      </>
    );
  } else if (user.email.toLowerCase() === invitation.email.toLowerCase()) {
    body = (
      <>
        <p className="text-sm text-muted-foreground">
          {t("app.invitation.signed_in_as")} <Address>{user.email}</Address>
        </p>
        {alert}
        <div className="flex flex-col gap-2">
          <Button
            disabled={busy}
            aria-busy={busy}
            onClick={() => press(props.onAccept)}
          >
            {t("app.invitation.accept")}
          </Button>
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => press(props.onSignOut)}
          >
            {t("app.sign_out")}
          </Button>
        </div>
      </>
    );
  } else {
    // Someone else's session: the server would refuse, so the page says why
    // first and offers the way on.
    body = (
      <>
        <div className="flex flex-col gap-1 text-sm text-muted-foreground">
          <p>
            {t("app.invitation.for")} <Address>{invitation.email}</Address>
          </p>
          <p>
            {t("app.invitation.signed_in_as")} <Address>{user.email}</Address>
          </p>
        </div>
        <p className="text-sm">{t("app.invitation.mismatch")}</p>
        {alert}
        <Button
          disabled={busy}
          aria-busy={busy}
          onClick={() => press(props.onSignOut)}
        >
          {t("app.sign_out")}
        </Button>
      </>
    );
  }

  return (
    <EntryPage
      title={t("app.invitation.title", {
        organization: invitation.organizationName,
      })}
      description={t("app.invitation.description", {
        role: t(`app.role.${invitation.role}`),
      })}
    >
      {body}
    </EntryPage>
  );
}
