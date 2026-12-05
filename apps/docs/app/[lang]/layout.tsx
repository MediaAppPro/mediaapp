import "../global.css";
import { i18nProvider } from "fumadocs-ui/i18n";
import { RootProvider } from "fumadocs-ui/provider/next";
import type { ReactNode } from "react";
import { directionOf } from "@/lib/i18n";
import { translations } from "@/lib/layout.shared";

export default async function Layout({
  params,
  children,
}: {
  params: Promise<{ lang: string }>;
  children: ReactNode;
}) {
  const { lang } = await params;
  const dir = directionOf(lang);

  return (
    <html lang={lang} dir={dir} suppressHydrationWarning>
      <body className="flex min-block-screen flex-col">
        <RootProvider dir={dir} i18n={i18nProvider(translations, lang)}>
          {children}
        </RootProvider>
      </body>
    </html>
  );
}
