// A module's web manifest, for tests.
import { defineWebModule } from "@mediaapp/ui";
import { createRoute, lazyRouteComponent } from "@tanstack/react-router";
import { StickyNoteIcon } from "lucide-react";
import { loads } from "../loads.ts";

export default defineWebModule({
  id: "notes",
  routes: (parent) => [
    createRoute({
      getParentRoute: () => parent,
      path: "list",
      component: lazyRouteComponent(() => {
        loads.push("notes.page");
        return import("./page.tsx");
      }, "Page"),
    }),
  ],
  navigation: [
    {
      key: "notes.nav.list",
      description: "notes.nav.list.description",
      path: "/notes/list",
      icon: StickyNoteIcon,
    },
    { key: "notes.nav.admin", path: "/notes/list", permission: "notes.admin" },
  ],
  itemPanels: [
    {
      key: "notes.panel",
      load: () => {
        loads.push("notes.panel");
        return import("./panel.tsx");
      },
    },
  ],
  notifications: {
    note_shared: { to: ({ noteId }) => `/notes/list?note=${String(noteId)}` },
    note_due: { to: () => "/notes/list" },
  },
  messages: {
    en: () => {
      loads.push("notes.en");
      return import("./en.json");
    },
    ar: () => {
      loads.push("notes.ar");
      return import("./ar.json");
    },
  },
});
