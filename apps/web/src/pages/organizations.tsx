import type { SessionUser } from "@mediaapp/shared";
import {
  Button,
  Item,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@mediaapp/ui";
import { ChevronRightIcon } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { errorMessage } from "../explain.ts";
import type { Organization } from "../session.ts";
import { EntryPage, Failure } from "./entry.tsx";

/**
 * Shown to someone who is signed in with no organization selected: the
 * organizations they belong to, to choose the one to work in, or a note
 * when they belong to none.
 */
export function Organizations(props: {
  user: SessionUser;
  organizations: readonly Organization[];
  onChoose: (orgId: string) => Promise<void>;
  onSignOut: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const [failure, setFailure] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const none = props.organizations.length === 0;

  function run(action: () => Promise<void>) {
    setFailure(null);
    setBusy(true);
    action().catch((error: unknown) => {
      setFailure(error);
      setBusy(false);
    });
  }

  return (
    <EntryPage
      title={t(
        none ? "app.organizations.none.title" : "app.organizations.title",
      )}
      description={
        <>
          {t("app.organizations.signed_in_as")}{" "}
          <bdi className="font-medium text-foreground">{props.user.email}</bdi>
        </>
      }
    >
      {none ? (
        <p className="text-sm">{t("app.organizations.none")}</p>
      ) : (
        <ItemGroup role="list">
          {props.organizations.map((organization) => (
            <div key={organization.orgId} role="listitem">
              <Item
                render={
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      run(() => props.onChoose(organization.orgId))
                    }
                  />
                }
                className="inline-full text-start disabled:opacity-50"
              >
                <ItemContent>
                  <ItemTitle>{organization.name}</ItemTitle>
                  <ItemDescription>
                    {t(`app.role.${organization.role}`)}
                  </ItemDescription>
                </ItemContent>
                <ChevronRightIcon
                  aria-hidden="true"
                  className="block-4.5 inline-4.5 shrink-0 text-muted-foreground rtl:rotate-180"
                />
              </Item>
            </div>
          ))}
        </ItemGroup>
      )}
      {failure ? <Failure>{errorMessage(t, failure)}</Failure> : null}
      <Button
        variant="secondary"
        disabled={busy}
        onClick={() => run(props.onSignOut)}
      >
        {t("app.sign_out")}
      </Button>
    </EntryPage>
  );
}
