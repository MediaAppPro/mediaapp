import type { SessionUser } from "@mediaapp/shared";
import { Button } from "@mediaapp/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { errorMessage } from "../explain.ts";
import { EntryPage, Failure } from "./entry.tsx";

/** A page's two buttons: one at a time, with what the server refused. */
function useSteps() {
  const [failure, setFailure] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const run = (action: () => Promise<void>) => {
    setFailure(null);
    setBusy(true);
    action().catch((error: unknown) => {
      setFailure(error);
      setBusy(false);
    });
  };
  return { failure, busy, run };
}

/**
 * Shown when a link is for another organization of the person's than the one
 * they work in. It asks, because switching changes every open tab.
 */
export function SwitchOrganization(props: {
  /** The name of the organization the link is for. */
  organization: string;
  /** The name of the one they work in. */
  current: string;
  onSwitch: () => Promise<void>;
  /** Leaves the link for the app's first page. */
  onLeave: () => void;
}) {
  const { t } = useTranslation();
  const { organization, current } = props;
  const { failure, busy, run } = useSteps();
  return (
    <EntryPage
      title={t("app.link.switch.title", { organization })}
      description={t("app.link.switch.description", { organization, current })}
    >
      <p className="text-sm">{t("app.link.switch.tabs")}</p>
      {failure ? <Failure>{errorMessage(t, failure)}</Failure> : null}
      <div className="flex flex-col gap-2">
        <Button
          disabled={busy}
          aria-busy={busy}
          onClick={() => run(props.onSwitch)}
        >
          {t("app.link.switch.submit")}
        </Button>
        <Button variant="secondary" disabled={busy} onClick={props.onLeave}>
          {t("app.link.switch.stay")}
        </Button>
      </div>
    </EntryPage>
  );
}

/**
 * Shown when a link is for an organization the person does not belong to. It
 * says no more about that organization, not even whether it exists.
 */
export function NotYourOrganization(props: {
  user: SessionUser;
  /** Signs out and stays at the link, for another account to open it. */
  onSignOut: () => Promise<void>;
  onLeave: () => void;
}) {
  const { t } = useTranslation();
  const { failure, busy, run } = useSteps();
  return (
    <EntryPage
      title={t("app.link.not_member.title")}
      description={
        <>
          {t("app.organizations.signed_in_as")}{" "}
          <bdi className="font-medium text-foreground">{props.user.email}</bdi>
        </>
      }
    >
      <p className="text-sm">{t("app.link.not_member")}</p>
      {failure ? <Failure>{errorMessage(t, failure)}</Failure> : null}
      <div className="flex flex-col gap-2">
        <Button disabled={busy} onClick={props.onLeave}>
          {t("app.invitation.leave")}
        </Button>
        <Button
          variant="secondary"
          disabled={busy}
          onClick={() => run(props.onSignOut)}
        >
          {t("app.sign_out")}
        </Button>
      </div>
    </EntryPage>
  );
}
