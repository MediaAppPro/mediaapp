import type { Locale } from "./locale.ts";
import { messages } from "./messages.ts";

export function App({ locale }: { locale: Locale }) {
  const t = messages[locale];
  return (
    <main style={{ paddingInline: "1rem" }}>
      <h1>{t["app.name"]}</h1>
      <p>{t["app.status"]}</p>
    </main>
  );
}
