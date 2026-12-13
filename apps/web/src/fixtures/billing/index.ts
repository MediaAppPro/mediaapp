// A module's web manifest, for tests.
import { defineWebModule } from "@mediaapp/ui";
import { createRoute, lazyRouteComponent } from "@tanstack/react-router";
import { loads } from "../loads.ts";

export default defineWebModule({
  id: "billing",
  routes: (parent) => [
    createRoute({
      getParentRoute: () => parent,
      path: "list",
      component: lazyRouteComponent(() => {
        loads.push("billing.page");
        return import("./page.tsx");
      }, "Page"),
    }),
  ],
  navigation: [
    { key: "billing.nav.list", path: "/billing/list" },
    {
      key: "billing.nav.admin",
      path: "/billing/list",
      permission: "billing.admin",
    },
  ],
  itemPanels: [
    {
      key: "billing.panel",
      load: () => {
        loads.push("billing.panel");
        return import("./panel.tsx");
      },
    },
  ],
  notifications: {
    invoice_paid: { to: () => "/billing/list" },
  },
  messages: {
    en: () => {
      loads.push("billing.en");
      return import("./en.json");
    },
    ar: () => {
      loads.push("billing.ar");
      return import("./ar.json");
    },
  },
});
