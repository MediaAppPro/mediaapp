// What a module's notifications say and where they lead, for tests.
import type { NotificationKinds } from "@mediaapp/shared";

export default {
  note_shared: {
    to: ({ noteId }) => `/notes/list?note=${String(noteId)}`,
    line: {
      en: "{{actor}} shared the note “{{title}}” with you",
      ar: "شارك {{actor}} معك الملاحظة «{{title}}»",
    },
  },
  note_due: {
    to: () => "/notes/list",
    line: {
      en: "The note “{{title}}” is due today",
      ar: "موعد الملاحظة «{{title}}» اليوم",
    },
  },
} satisfies NotificationKinds;
