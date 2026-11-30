import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { directionOf, resolveLocale } from "./locale.ts";

const locale = resolveLocale(navigator.languages);
document.documentElement.lang = locale;
document.documentElement.dir = directionOf(locale);

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <StrictMode>
      <App locale={locale} />
    </StrictMode>,
  );
}
