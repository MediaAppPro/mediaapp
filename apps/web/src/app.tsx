import {
  DirectionProvider,
  Logo,
  TooltipProvider,
  useLocale,
} from "@mediaapp/ui";
import { RouterProvider } from "@tanstack/react-router";
import type { i18n } from "i18next";
import { type ReactNode, useEffect } from "react";
import { I18nextProvider, useTranslation } from "react-i18next";
import { directionOf } from "./locale.ts";
import type { AppRouter } from "./router.tsx";

/**
 * Direction follows the language being shown, on the page (`lang`, `dir`)
 * and in the components. Changing the language needs nothing else.
 */
function Direction({ children }: { children: ReactNode }) {
  const locale = useLocale();
  useEffect(() => {
    document.documentElement.lang = locale;
    document.documentElement.dir = directionOf(locale);
  }, [locale]);
  return (
    <DirectionProvider direction={directionOf(locale)}>
      {children}
    </DirectionProvider>
  );
}

/** The app's providers: messages, direction, tooltips, and routes. */
export function App(props: { i18n: i18n; router: AppRouter }) {
  return (
    <I18nextProvider i18n={props.i18n}>
      <Direction>
        <TooltipProvider>
          <RouterProvider router={props.router} />
        </TooltipProvider>
      </Direction>
    </I18nextProvider>
  );
}

/** Shown instead of the app: no session, or the bootstrap failed. */
export function Notice(props: {
  i18n: i18n;
  message: "app.signed_out" | "app.load_failed";
}) {
  return (
    <I18nextProvider i18n={props.i18n}>
      <Direction>
        <NoticeText message={props.message} />
      </Direction>
    </I18nextProvider>
  );
}

function NoticeText({ message }: { message: string }) {
  const { t } = useTranslation();
  return (
    <main className="flex min-block-screen items-center justify-center p-3">
      <div className="flex max-inline-sm flex-col items-center gap-5 rounded-3xl bg-card p-8 text-center inset-shadow-rim">
        <span className="flex block-12 inline-12 items-center justify-center rounded-xl bg-primary text-primary-foreground">
          <Logo className="block-9 inline-9" />
        </span>
        <p>{t(message)}</p>
      </div>
    </main>
  );
}
