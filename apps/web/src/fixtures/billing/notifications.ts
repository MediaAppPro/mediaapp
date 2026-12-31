// What a module's notifications say and where they lead, for tests.
import type { NotificationKinds } from "@mediaapp/shared";

export default {
  invoice_paid: {
    to: () => "/billing/list",
    line: {
      en: "The invoice “{{number}}” is paid",
      ar: "دُفعت الفاتورة «{{number}}»",
    },
  },
} satisfies NotificationKinds;
