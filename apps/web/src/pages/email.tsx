// The install's outgoing email, `/settings/email`, for an organization's
// owners (#104): whether it is set up, and a test email to their own
// address. It is read-only: email is configured in the server's environment.
import type { EmailStatus } from "@mediaapp/shared";
import { Badge, Button, PageHeader } from "@mediaapp/ui";
import { type ErrorComponentProps, getRouteApi } from "@tanstack/react-router";
import { type ReactNode, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { ApiError } from "../api.ts";
import { sendTestEmail } from "../email-admin.ts";
import { errorMessage } from "../explain.ts";
import { Failure } from "./entry.tsx";
import { SettingsHeader } from "./settings-nav.tsx";
import { Failed, Loading } from "./states.tsx";

const route = getRouteApi("/settings/email");

function Header() {
  const { t } = useTranslation();
  return (
    <SettingsHeader
      header={() => (
        <PageHeader
          title={t("app.email.title")}
          description={t("app.email.description")}
        />
      )}
    />
  );
}

/** A part of the page: its heading, then what it holds. */
function Part(props: { id: string; title: string; children: ReactNode }) {
  return (
    <section aria-labelledby={props.id} className="flex flex-col gap-3">
      <h2 id={props.id} className="text-base font-semibold">
        {props.title}
      </h2>
      {props.children}
    </section>
  );
}

/** How a test email went: not tried yet, sent, or refused with a code. */
type Result = { kind: "sent" } | { kind: "failed"; error: unknown } | null;

/** The SMTP reply code a refused test email came back with, if any. */
function replyCode(error: unknown): number | null {
  const code = error instanceof ApiError ? error.params["replyCode"] : null;
  return typeof code === "number" ? code : null;
}

/**
 * The status and the test button. `send` rejects with what the server
 * answered.
 */
export function EmailView(props: {
  status: EmailStatus;
  send: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const statusId = useId();
  const testId = useId();
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<Result>(null);
  const { status } = props;

  const send = () => {
    setSending(true);
    setResult(null);
    props
      .send()
      .then(() => setResult({ kind: "sent" }))
      .catch((error: unknown) => setResult({ kind: "failed", error }))
      .finally(() => setSending(false));
  };

  const code = result?.kind === "failed" ? replyCode(result.error) : null;
  return (
    <>
      <Header />
      <Part id={statusId} title={t("app.email.status")}>
        <div className="flex flex-col items-start gap-2">
          <Badge>{t(`app.email.status.${status}`)}</Badge>
          <p className="text-sm text-muted-foreground">
            {t(`app.email.status.${status}.help`)}
          </p>
        </div>
      </Part>
      <Part id={testId} title={t("app.email.test")}>
        <p className="text-sm text-muted-foreground">
          {t("app.email.test.help")}
        </p>
        {result?.kind === "failed" ? (
          <Failure>
            {errorMessage(t, result.error)}
            {code === null ? null : (
              <span className="block">
                {t("app.email.test.reply_code", { code })}
              </span>
            )}
          </Failure>
        ) : null}
        <div className="flex flex-wrap items-center gap-3">
          <Button
            disabled={status !== "configured" || sending}
            aria-busy={sending}
            onClick={send}
          >
            {t(sending ? "app.email.test.sending" : "app.email.test.send")}
          </Button>
          <p role="status" className="text-sm text-muted-foreground">
            {result?.kind === "sent" ? t("app.email.test.sent") : null}
          </p>
        </div>
      </Part>
    </>
  );
}

/** The page at `/settings/email`. */
export function EmailPage() {
  const status = route.useLoaderData();
  const { api } = route.useRouteContext();
  if (!api) return null;
  return <EmailView status={status} send={() => sendTestEmail(api)} />;
}

/** Shown while the status takes long to arrive. */
export function EmailLoading() {
  return (
    <>
      <Header />
      <Loading />
    </>
  );
}

/** Shown when the status could not be read. */
export function EmailFailed({ error }: ErrorComponentProps) {
  return (
    <>
      <Header />
      <Failed error={error} />
    </>
  );
}
