import { LOCALES } from "@mediaapp/shared";
import { Button, Entrance, Logo, enterStyle, useLocale } from "@mediaapp/ui";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { useChooseLocale } from "../language.ts";

/** A failed request's sentence, read out when it appears. */
export function Failure({ children }: { children: ReactNode }) {
  return (
    <p
      role="alert"
      className="rounded-2xl bg-destructive/10 px-4 py-3 text-sm text-destructive"
    >
      {children}
    </p>
  );
}

/**
 * The frame of the pages before the app: sign in, choose an organization,
 * and the notice when the app cannot load. A card on the shell colour with
 * the logo, and the other language one press away under it.
 */
export function EntryPage(props: {
  title: string;
  description?: ReactNode;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const locale = useLocale();
  const chooseLocale = useChooseLocale();
  // The other language's messages did not arrive: it is not shown.
  const [unavailable, setUnavailable] = useState(false);
  return (
    <Entrance className="flex min-block-screen flex-col items-center justify-center gap-3 p-3 max-lg:p-4">
      <main
        className="flex inline-full max-inline-sm enter-rise flex-col gap-6 rounded-3xl bg-card p-8 inset-shadow-rim max-sm:px-5 max-sm:py-6"
        style={enterStyle(0)}
      >
        <span className="flex block-12 inline-12 items-center justify-center rounded-xl bg-primary text-primary-foreground">
          <Logo className="block-9 inline-9" />
        </span>
        <header className="flex flex-col gap-1.5">
          <h1 className="type-title">{props.title}</h1>
          {props.description ? (
            <p className="text-sm text-muted-foreground">{props.description}</p>
          ) : null}
        </header>
        {props.children}
      </main>
      <nav aria-label={t("app.language.label")}>
        {LOCALES.filter((other) => other !== locale).map((other) => (
          <Button
            key={other}
            variant="ghost"
            lang={other}
            onClick={() => {
              setUnavailable(false);
              void chooseLocale(other).then((changed) =>
                setUnavailable(!changed),
              );
            }}
          >
            {t(`app.language.${other}`)}
          </Button>
        ))}
      </nav>
      {unavailable ? <Failure>{t("app.language.failed")}</Failure> : null}
    </Entrance>
  );
}
