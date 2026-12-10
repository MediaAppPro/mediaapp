import type { Locale } from "@mediaapp/shared";
import { DirectionProvider } from "@mediaapp/ui";
import { RouterProvider } from "@tanstack/react-router";
import type { i18n } from "i18next";
import { I18nextProvider, useTranslation } from "react-i18next";
import { directionOf } from "./locale.ts";
import type { AppRouter } from "./router.tsx";

/** The app's providers: direction, messages, and routes. */
export function App(props: { locale: Locale; i18n: i18n; router: AppRouter }) {
  return (
    <DirectionProvider direction={directionOf(props.locale)}>
      <I18nextProvider i18n={props.i18n}>
        <RouterProvider router={props.router} />
      </I18nextProvider>
    </DirectionProvider>
  );
}

/** Shown instead of the app: no session, or the bootstrap failed. */
export function Notice(props: {
  locale: Locale;
  i18n: i18n;
  message: "app.signed_out" | "app.load_failed";
}) {
  return (
    <DirectionProvider direction={directionOf(props.locale)}>
      <I18nextProvider i18n={props.i18n}>
        <NoticeText message={props.message} />
      </I18nextProvider>
    </DirectionProvider>
  );
}

function NoticeText({ message }: { message: string }) {
  const { t } = useTranslation();
  return (
    <main>
      <p>{t(message)}</p>
    </main>
  );
}
