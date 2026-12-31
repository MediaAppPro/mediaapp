// A made-up module for layout.html: five destinations, which the bottom bar
// leaves to "More" and Home, a page with the shapes a module page uses (stat
// cards, a list, a highlighted card), and the notifications it sends.
import {
  Card,
  CardDescription,
  Item,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
  PageHeader,
  defineWebModule,
} from "@mediaapp/ui";
import { createRoute } from "@tanstack/react-router";
import {
  ActivityIcon,
  ArchiveIcon,
  CircleCheckIcon,
  LayoutGridIcon,
  WorkflowIcon,
} from "lucide-react";
import { useTranslation } from "react-i18next";

const DESTINATIONS = [
  { key: "today", icon: ActivityIcon },
  { key: "projects", icon: LayoutGridIcon },
  { key: "review", icon: CircleCheckIcon },
  { key: "archive", icon: ArchiveIcon },
  { key: "workflows", icon: WorkflowIcon },
] as const;

const en = {
  "studio.nav.today.description": "The day's tasks, and how far each one is.",
  "studio.nav.projects.description":
    "Every project, with its steps and deadlines.",
  "studio.nav.review.description": "Work that is waiting for an answer.",
  "studio.nav.archive.description": "Finished work, ready to find again.",
  "studio.nav.today": "Today",
  "studio.nav.projects": "Projects",
  "studio.nav.review": "Review",
  "studio.nav.archive": "Archive",
  "studio.nav.workflows": "Workflows",
  "studio.page.title": "Today's work",
  "studio.page.description": "North Studio Productions · Saturday, December 5",
  "studio.planned": "tasks planned",
  "studio.done": "done",
  "studio.progress": "in progress",
  "studio.waiting": "waiting for review",
  "studio.row": "Ramadan Series · Episode 12 · Colour grading and final mix",
  "studio.panel": "Steps",
  "studio.panel.row": "Edit · Hassan Abdelrahman Al-Mansouri · due Friday",
  "studio.name": "Studio",
  "studio.steps.shoot": "Shoot",
  "studio.steps.shoot.settings.label": "Name of the step",
  "studio.steps.shoot.settings.notes": "Notes for whoever does it",
  "studio.steps.shoot.settings.days": "Days it takes",
  "studio.steps.shoot.settings.urgent": "Urgent",
  "studio.steps.shoot.settings.place": "Place",
  "studio.steps.shoot.settings.place.studio": "In the studio",
  "studio.steps.shoot.settings.place.outside": "Outside",
  "studio.steps.shoot.settings.cameras": "Cameras",
  "studio.steps.shoot.outcomes.done": "Everything is shot",
  "studio.steps.shoot.outcomes.cut_short": "Shot in part",
  "studio.steps.copy": "Copy to the archive",
  "studio.steps.copy.outcomes.copied": "Copied",
  "studio.permission.task.read": "See the workspace's tasks and their steps",
  "studio.permission.task.assign":
    "Assign tasks to members of the workspace, and move their deadlines",
  "studio.permission.review.approve": "Approve or send back work under review",
  "studio.description":
    "Plans the day's production work and follows it as it happens.",
  "studio.notifications.task_assigned": "{{actor}} assigned you “{{task}}”",
  "studio.notifications.task_assigned.label": "A task is assigned to me",
  "studio.notifications.review_requested":
    "{{actor}} asked you to review “{{task}}”",
  "studio.notifications.review_requested.label": "My review is asked for",
  "studio.notifications.comment_added": "{{actor}} commented on “{{task}}”",
  "studio.notifications.comment_added.label":
    "Someone comments on a task of mine",
  "studio.notifications.due_soon": "“{{task}}” is due tomorrow",
  "studio.notifications.due_soon.label": "A task of mine is due soon",
  "studio.notifications.task_changed": "{{actor}} changed “{{task}}”",
  "studio.notifications.task_changed.label": "A task I follow changes",
};

const ar: typeof en = {
  "studio.nav.today.description": "مهام اليوم وما وصل إليه كل منها.",
  "studio.nav.projects.description": "كل المشاريع بخطواتها ومواعيدها.",
  "studio.nav.review.description": "الأعمال التي تنتظر ردًا.",
  "studio.nav.archive.description": "الأعمال المنجزة، ليسهل العثور عليها.",
  "studio.nav.today": "اليوم",
  "studio.nav.projects": "المشاريع",
  "studio.nav.review": "المراجعة",
  "studio.nav.archive": "الأرشيف",
  "studio.nav.workflows": "سير العمل",
  "studio.page.title": "عمل اليوم",
  "studio.page.description": "استوديو الشمال للإنتاج · السبت، 5 ديسمبر",
  "studio.planned": "مهام مخطط لها",
  "studio.done": "منجزة",
  "studio.progress": "قيد التنفيذ",
  "studio.waiting": "بانتظار المراجعة",
  "studio.row": "مسلسل رمضان · الحلقة 12 · تصحيح الألوان والمزج النهائي",
  "studio.panel": "الخطوات",
  "studio.panel.row": "المونتاج · حسن عبد الرحمن المنصوري · موعده الجمعة",
  "studio.name": "الاستوديو",
  "studio.steps.shoot": "تصوير",
  "studio.steps.shoot.settings.label": "اسم الخطوة",
  "studio.steps.shoot.settings.notes": "ملاحظات لمن ينفّذها",
  "studio.steps.shoot.settings.days": "الأيام اللازمة",
  "studio.steps.shoot.settings.urgent": "عاجل",
  "studio.steps.shoot.settings.place": "المكان",
  "studio.steps.shoot.settings.place.studio": "في الاستوديو",
  "studio.steps.shoot.settings.place.outside": "في الخارج",
  "studio.steps.shoot.settings.cameras": "الكاميرات",
  "studio.steps.shoot.outcomes.done": "صُوّر كل شيء",
  "studio.steps.shoot.outcomes.cut_short": "صُوّر جزء منه",
  "studio.steps.copy": "نسخ إلى الأرشيف",
  "studio.steps.copy.outcomes.copied": "نُسخ",
  "studio.permission.task.read": "عرض مهام مساحة العمل وخطواتها",
  "studio.permission.task.assign":
    "إسناد المهام إلى أعضاء مساحة العمل وتغيير مواعيدها",
  "studio.permission.review.approve": "اعتماد العمل قيد المراجعة أو إعادته",
  "studio.description": "يخطط أعمال الإنتاج اليومية ويتابعها أثناء تنفيذها.",
  "studio.notifications.task_assigned": "أسند إليك {{actor}} «{{task}}»",
  "studio.notifications.task_assigned.label": "إسناد مهمة إليّ",
  "studio.notifications.review_requested":
    "طلب منك {{actor}} مراجعة «{{task}}»",
  "studio.notifications.review_requested.label": "طلب مراجعتي",
  "studio.notifications.comment_added": "علّق {{actor}} على «{{task}}»",
  "studio.notifications.comment_added.label": "تعليق على مهمة لي",
  "studio.notifications.due_soon": "موعد «{{task}}» غدًا",
  "studio.notifications.due_soon.label": "اقتراب موعد مهمة لي",
  "studio.notifications.task_changed": "غيّر {{actor}} «{{task}}»",
  "studio.notifications.task_changed.label": "تغيير مهمة أتابعها",
};

function Page() {
  const { t } = useTranslation("studio");
  const stats = [
    [6, "studio.planned"],
    [1, "studio.done"],
    [3, "studio.progress"],
    [1, "studio.waiting"],
  ] as const;
  return (
    <>
      <PageHeader
        title={t("studio.page.title")}
        description={t("studio.page.description")}
      />
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {stats.map(([value, key]) => (
          <Card key={key} highlight={key === "studio.progress"}>
            <span className="type-figure">{value}</span>
            <CardDescription>{t(key)}</CardDescription>
          </Card>
        ))}
      </div>
      <ItemGroup>
        {["Hassan Abdelrahman Al-Mansouri", "Zainab Mostafavi", "Omar"].map(
          (name) => (
            <Item key={name}>
              <ItemContent>
                <ItemTitle>{name}</ItemTitle>
                <ItemDescription>{t("studio.row")}</ItemDescription>
              </ItemContent>
            </Item>
          ),
        )}
      </ItemGroup>
    </>
  );
}

/** A panel on the item page, as a module adds one. */
function Steps() {
  const { t } = useTranslation("studio");
  return (
    <ItemGroup>
      <Item>
        <ItemContent>
          <ItemDescription>{t("studio.panel.row")}</ItemDescription>
        </ItemContent>
      </Item>
    </ItemGroup>
  );
}

export const studio = defineWebModule({
  id: "studio",
  routes: (parent) =>
    DESTINATIONS.map(({ key }) =>
      createRoute({ getParentRoute: () => parent, path: key, component: Page }),
    ),
  navigation: DESTINATIONS.map(({ key, icon }) => ({
    key: `studio.nav.${key}`,
    // The last one gives none: its card has the icon and the label alone.
    ...(key === "workflows"
      ? {}
      : { description: `studio.nav.${key}.description` }),
    path: `/studio/${key}`,
    icon,
  })),
  itemPanels: [{ key: "studio.panel", load: async () => ({ default: Steps }) }],
  notifications: {
    task_assigned: { to: () => "/studio/today" },
    review_requested: { to: () => "/studio/review" },
    comment_added: { to: () => "/studio/projects" },
    due_soon: { to: () => "/studio/today" },
    task_changed: { to: () => "/studio/projects" },
  },
  messages: {
    en: async () => en,
    ar: async () => ar,
  },
});
