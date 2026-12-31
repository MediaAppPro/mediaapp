// What core's own notifications say and where they lead (#103, #173). The
// types themselves, with their defaults, are core's `CORE_NOTIFICATIONS`.
import type { NotificationKind, NotificationKinds } from "./kind.ts";

/** A notification about an item opens its page. */
const itemPage: NotificationKind["to"] = ({ itemId }) =>
  typeof itemId === "string" ? `/items/${encodeURIComponent(itemId)}` : "";

/** A step that has a name of its own is called by it too. */
const named: NotificationKind["form"] = ({ stepName }) =>
  typeof stepName === "string" ? "named" : undefined;

export const CORE_NOTIFICATION_KINDS = {
  team_no_lead: {
    // There is no team page yet, so it opens nothing (#103).
    to: () => "",
    line: {
      en: "“{{team}}” has no lead",
      ar: "لم يعد للفريق «{{team}}» قائد",
    },
  },
  workflow_step_given: {
    to: itemPage,
    form: named,
    line: {
      en: {
        other: "Step {{step}} of “{{item}}” is yours",
        named: "Step {{step}}, {{stepName}}, of “{{item}}” is yours",
      },
      ar: {
        other: "الخطوة {{step}} في «{{item}}» لديك الآن",
        named: "الخطوة {{step}}، {{stepName}}، في «{{item}}» لديك الآن",
      },
    },
  },
  workflow_item_returned: {
    to: itemPage,
    form: named,
    line: {
      en: {
        other: "{{actor}} sent “{{item}}” back to you, at step {{step}}",
        named:
          "{{actor}} sent “{{item}}” back to you, at step {{step}}, {{stepName}}",
      },
      ar: {
        other: "أعاد إليك {{actor}} «{{item}}»، عند الخطوة {{step}}",
        named:
          "أعاد إليك {{actor}} «{{item}}»، عند الخطوة {{step}}، {{stepName}}",
      },
    },
  },
  workflow_team_waiting: {
    to: itemPage,
    form: named,
    line: {
      en: {
        other: "Step {{step}} of “{{item}}” waits for your team",
        named: "Step {{step}}, {{stepName}}, of “{{item}}” waits for your team",
      },
      ar: {
        other: "الخطوة {{step}} في «{{item}}» تنتظر فريقك",
        named: "الخطوة {{step}}، {{stepName}}، في «{{item}}» تنتظر فريقك",
      },
    },
  },
  workflow_needs_manager: {
    to: itemPage,
    form: named,
    line: {
      en: {
        other:
          "Step {{step}} of “{{item}}” waits for you to choose who does it",
        named:
          "Step {{step}}, {{stepName}}, of “{{item}}” waits for you to choose who does it",
      },
      ar: {
        other: "الخطوة {{step}} في «{{item}}» تنتظر أن تختار من ينفّذها",
        named:
          "الخطوة {{step}}، {{stepName}}، في «{{item}}» تنتظر أن تختار من ينفّذها",
      },
    },
  },
  workflow_step_failed: {
    to: itemPage,
    form: named,
    line: {
      en: {
        other: "Step {{step}} failed in “{{item}}”, and waits for you",
        named:
          "Step {{step}}, {{stepName}}, failed in “{{item}}”, and waits for you",
      },
      ar: {
        other: "فشلت الخطوة {{step}} في «{{item}}»، وهي تنتظرك",
        named: "فشلت الخطوة {{step}}، {{stepName}}، في «{{item}}»، وهي تنتظرك",
      },
    },
  },
  workflow_step_taken: {
    to: itemPage,
    form: named,
    line: {
      en: {
        other: "{{actor}} took step {{step}} of “{{item}}” from you",
        named:
          "{{actor}} took step {{step}}, {{stepName}}, of “{{item}}” from you",
      },
      ar: {
        other: "أخذ منك {{actor}} الخطوة {{step}} في «{{item}}»",
        named: "أخذ منك {{actor}} الخطوة {{step}}، {{stepName}}، في «{{item}}»",
      },
    },
  },
  workflow_ended: {
    to: itemPage,
    // How it ended; `other` is for a way this version does not know.
    form: ({ state }) => (typeof state === "string" ? state : undefined),
    line: {
      en: {
        other: "The workflow of “{{item}}” ended",
        done: "The workflow of “{{item}}” is done",
        rejected: "{{actor}} rejected “{{item}}”",
        cancelled: "{{actor}} cancelled the workflow of “{{item}}”",
      },
      ar: {
        other: "انتهى سير عمل «{{item}}»",
        done: "اكتمل سير عمل «{{item}}»",
        rejected: "رفض {{actor}} «{{item}}»",
        cancelled: "ألغى {{actor}} سير عمل «{{item}}»",
      },
    },
  },
} satisfies NotificationKinds;
