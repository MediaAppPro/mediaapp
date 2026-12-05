import type { Locale } from "@mediaapp/shared";
import { RouterProvider } from "@tanstack/react-router";
import type { i18n } from "i18next";
import { I18nProvider } from "react-aria-components";
import { I18nextProvider, useTranslation } from "react-i18next";
import type { AppRouter } from "./router.tsx";

/** The app's providers: locale and direction, messages, and routes. */
export function App(props: { locale: Locale; i18n: i18n; router: AppRouter }) {
  return (
    <I18nProvider locale={props.locale}>
      <I18nextProvider i18n={props.i18n}>
        <RouterProvider router={props.router} />
      </I18nextProvider>
    </I18nProvider>
  );
}

/** Shown instead of the app: no session, or the bootstrap failed. */
export function Notice(props: {
  locale: Locale;
  i18n: i18n;
  message: "app.signed_out" | "app.load_failed";
}) {
  return (
    <I18nProvider locale={props.locale}>
      <I18nextProvider i18n={props.i18n}>
        <NoticeText message={props.message} />
      </I18nextProvider>
    </I18nProvider>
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
