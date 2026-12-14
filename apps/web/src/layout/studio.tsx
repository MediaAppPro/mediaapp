// A made-up module for layout.html: five destinations, so the bottom bar is
// full and "More" has some of its own, and a page with the shapes a module
// page uses (stat cards, a list, a highlighted card).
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
  "studio.description":
    "Plans the day's production work and follows it as it happens.",
};

const ar: typeof en = {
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
  "studio.description": "يخطط أعمال الإنتاج اليومية ويتابعها أثناء تنفيذها.",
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
    path: `/studio/${key}`,
    icon,
  })),
  itemPanels: [{ key: "studio.panel", load: async () => ({ default: Steps }) }],
  messages: {
    en: async () => en,
    ar: async () => ar,
  },
});
