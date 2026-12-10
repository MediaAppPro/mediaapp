// The approved reference board, built from the shared components and the
// theme's utilities. It is what the visual direction is checked against, in
// both languages and both colour schemes.
import {
  Badge,
  Button,
  Card,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  IconChip,
  Item,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
  SegmentedControl,
  SegmentedControlItem,
  enterStyle,
  useLocale,
} from "@mediaapp/ui";
import {
  ArrowUpRightIcon,
  CheckIcon,
  CircleCheckIcon,
  ClockIcon,
  ListIcon,
  type LucideIcon,
  PlayIcon,
  ScissorsIcon,
  VideoIcon,
} from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";

const TOTAL = 6;
const HOURS = [9, 10, 11, 12, 13, 14, 15, 16, 17] as const;
const NOW = 13;

/** "09:00", in the digits of the language shown. */
function useClock(): (hour: number) => string {
  const locale = useLocale();
  const format = new Intl.DateTimeFormat(locale, {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  return (hour) => format.format(new Date(2026, 11, 5, hour));
}

const stats: readonly {
  key: "planned" | "done" | "progress" | "waiting";
  count: number;
  icon: LucideIcon;
  /** Points along the reading direction, so it turns around in Arabic. */
  directional?: boolean;
  highlight?: boolean;
}[] = [
  { key: "planned", count: 6, icon: ListIcon, directional: true },
  { key: "done", count: 1, icon: CheckIcon },
  {
    key: "progress",
    count: 3,
    icon: PlayIcon,
    directional: true,
    highlight: true,
  },
  { key: "waiting", count: 1, icon: ClockIcon },
];

function Stats() {
  const { t } = useTranslation();
  const count = new Intl.NumberFormat(useLocale());
  return (
    <div className="flex flex-wrap items-stretch gap-3">
      {stats.map((stat, index) => (
        <Card
          key={stat.key}
          interactive
          highlight={stat.highlight === true}
          className="flex-[1_1_220px] enter-rise gap-4.5"
          style={enterStyle(index + 1)}
        >
          <CardHeader>
            <IconChip aria-hidden="true">
              <stat.icon
                className={stat.directional ? "rtl:-scale-x-100" : undefined}
              />
            </IconChip>
            {/* Stretched over the card: the card is the target. */}
            <Button
              variant={stat.highlight ? "secondary" : "default"}
              size="icon-sm"
              aria-label={t("preview.stat.open", {
                label: t(`preview.stat.${stat.key}`),
              })}
              className="after:absolute after:inset-0"
            >
              <ArrowUpRightIcon className="rtl:-scale-x-100" />
            </Button>
          </CardHeader>
          <div className="flex flex-col gap-0.5">
            <span className="type-figure">{count.format(stat.count)}</span>
            <CardDescription>{t(`preview.stat.${stat.key}`)}</CardDescription>
          </div>
          <CardFooter>
            <div aria-hidden="true" className="flex items-center gap-1.25">
              {Array.from({ length: TOTAL }, (_, pip) => (
                <span
                  key={pip}
                  className={
                    pip < stat.count
                      ? "block-2 inline-2 enter-pop rounded-full bg-foreground in-data-highlight:bg-current"
                      : "block-2 inline-2 enter-pop rounded-full bg-dot-off in-data-highlight:bg-current in-data-highlight:opacity-28"
                  }
                  style={enterStyle(pip)}
                />
              ))}
            </div>
            <span className="text-xs text-muted-foreground in-data-highlight:text-current in-data-highlight:opacity-85">
              {t("preview.stat.of", { total: count.format(TOTAL) })}
            </span>
          </CardFooter>
        </Card>
      ))}
    </div>
  );
}

const stageBar = {
  script: "bg-stage-script",
  shoot: "bg-stage-shoot",
  edit: "bg-stage-edit",
  review: "bg-stage-review",
  publish: "bg-stage-publish",
} as const;

/** `from` and `to` are grid lines: 1 is 09:00, 10 is 18:00. */
const people: readonly {
  key: "hassan" | "zainab" | "omar_s" | "noor" | "sara_k";
  tasks: readonly {
    key: string;
    stage: keyof typeof stageBar;
    from: number;
    to: number;
  }[];
}[] = [
  { key: "hassan", tasks: [{ key: "promo", stage: "edit", from: 1, to: 4 }] },
  {
    key: "zainab",
    tasks: [{ key: "series", stage: "review", from: 3, to: 6 }],
  },
  {
    key: "omar_s",
    tasks: [{ key: "documentary", stage: "shoot", from: 2, to: 7 }],
  },
  {
    key: "noor",
    tasks: [
      { key: "trailer", stage: "script", from: 1, to: 3 },
      { key: "morning", stage: "script", from: 5, to: 8 },
    ],
  },
  {
    key: "sara_k",
    tasks: [{ key: "bulletin", stage: "publish", from: 7, to: 10 }],
  },
];

// The people column (200px) and the gap after it (12px), then nine hours.
const TIMELINE_ROW =
  "grid grid-cols-[200px_minmax(0,1fr)] items-center gap-3 py-0";
const NOW_COLUMN = HOURS.indexOf(NOW);

function Timeline() {
  const { t } = useTranslation();
  const clock = useClock();
  let block = 0;
  return (
    <section
      className="relative enter-rise px-3 pbs-1"
      style={enterStyle(5)}
      aria-label={t("preview.timeline.people")}
    >
      <div className={`${TIMELINE_ROW} min-block-8.5`}>
        <span className="text-sm text-muted-foreground">
          {t("preview.timeline.people")}
        </span>
        <div className="grid grid-cols-9 gap-1.5">
          {HOURS.map((hour) => (
            <span
              key={hour}
              className={
                hour === NOW
                  ? "invisible text-xs font-medium"
                  : "text-xs font-medium text-muted-foreground"
              }
            >
              {clock(hour)}
            </span>
          ))}
        </div>
      </div>
      <ItemGroup className="-mx-3">
        {people.map((person) => (
          <Item key={person.key} className={TIMELINE_ROW}>
            <div className="flex min-inline-0 items-center gap-3">
              <IconChip round aria-hidden="true">
                {t(`preview.person.${person.key}.initial`)}
              </IconChip>
              <ItemContent>
                <ItemTitle>{t(`preview.person.${person.key}`)}</ItemTitle>
                <ItemDescription>
                  {t(`preview.person.${person.key}.role`)}
                </ItemDescription>
              </ItemContent>
            </div>
            <div className="grid grid-cols-9 gap-1.5">
              {person.tasks.map((task) => (
                <a
                  key={task.key}
                  href={`#${task.key}`}
                  className="flex block-13 min-inline-0 enter-rise items-center gap-2.5 rounded-lg bg-block px-3 inset-shadow-rim transition-[translate,box-shadow] duration-base ease-out hover:-translate-y-0.5 hover:shadow-lift"
                  style={{
                    gridColumn: `${task.from} / ${task.to}`,
                    ...enterStyle(block++, { step: 60, delay: 200 }),
                  }}
                >
                  <span
                    aria-hidden="true"
                    className={`block-7 inline-1.5 shrink-0 rounded-full ${stageBar[task.stage]}`}
                  />
                  <span className="flex min-inline-0 flex-col">
                    <span className="truncate text-sm font-semibold">
                      {t(`preview.task.${task.key}`)}
                    </span>
                    <span className="truncate text-xs text-muted-foreground">
                      {t(`preview.task.${task.key}.state`)}
                    </span>
                  </span>
                </a>
              ))}
            </div>
          </Item>
        ))}
      </ItemGroup>
      {/* "Now": after the people column, at the start of the current hour. */}
      <div
        className="pointer-events-none absolute inset-y-0 start-[calc(224px+(100%-236px)*var(--now)/9+2px)]"
        style={{ "--now": NOW_COLUMN } as React.CSSProperties}
      >
        <Badge variant="accent" className="absolute inset-bs-1.5 start-2.5">
          {t("preview.timeline.now", { time: clock(NOW) })}
        </Badge>
        <span
          aria-hidden="true"
          className="absolute inset-bs-9.5 inset-be-0 start-0 inline-0.5 enter-draw rounded-full bg-accent"
        >
          <span className="absolute -inset-bs-1 -start-1 block-2.5 inline-2.5 rounded-full bg-accent">
            <span className="absolute inset-0 animate-ping-slow rounded-full bg-accent" />
          </span>
        </span>
      </div>
    </section>
  );
}

/** Tasks in progress at each hour, out of five. */
const load = [2, 3, 3, 2, 3, 2, 2, 1, 1] as const;
const ROWS = 5;

function DayChart() {
  const { t } = useTranslation();
  const clock = useClock();
  const count = new Intl.NumberFormat(useLocale());
  const [range, setRange] = useState("day");
  return (
    <Card
      className="enter-rise gap-4.5 px-5 pbs-4.5 pbe-5"
      style={enterStyle(6)}
    >
      <CardHeader>
        <div className="flex flex-col gap-0.5">
          <CardTitle>{t("preview.chart.title")}</CardTitle>
          <CardDescription>{t("preview.chart.description")}</CardDescription>
        </div>
        <SegmentedControl
          aria-label={t("preview.chart.range")}
          value={range}
          onValueChange={(value) => setRange(value as string)}
        >
          <SegmentedControlItem value="day">
            {t("preview.chart.day")}
          </SegmentedControlItem>
          <SegmentedControlItem value="week">
            {t("preview.chart.week")}
          </SegmentedControlItem>
        </SegmentedControl>
      </CardHeader>
      <ul className="grid grid-cols-9 gap-1.5">
        {HOURS.map((hour, column) => {
          const filled = load[column] ?? 0;
          return (
            <li
              key={hour}
              className="group/column flex flex-col items-center gap-2.5"
              aria-label={t("preview.chart.count", {
                time: clock(hour),
                count: count.format(filled) as never,
              })}
            >
              <div aria-hidden="true" className="flex flex-col gap-1.75">
                {Array.from({ length: ROWS }, (_, row) => {
                  const on = row >= ROWS - filled;
                  return (
                    <span
                      key={row}
                      className={
                        !on
                          ? "block-3.5 inline-3.5 enter-pop rounded-full bg-dot-off"
                          : hour === NOW
                            ? "block-3.5 inline-3.5 enter-pop rounded-full bg-accent transition-[scale] duration-fast ease-out group-hover/column:scale-120"
                            : "block-3.5 inline-3.5 enter-pop rounded-full bg-foreground transition-[scale] duration-fast ease-out group-hover/column:scale-120"
                      }
                      style={enterStyle(column * ROWS + row, {
                        step: 18,
                        delay: 350,
                      })}
                    />
                  );
                })}
              </div>
              <span
                aria-hidden="true"
                className={
                  hour === NOW
                    ? "text-xs font-semibold"
                    : "text-xs font-medium text-muted-foreground"
                }
              >
                {clock(hour)}
              </span>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

const attention = [
  {
    key: "review",
    icon: CircleCheckIcon,
    stage: "text-stage-review",
    tag: "review",
    hour: 11,
  },
  {
    key: "shoot",
    icon: VideoIcon,
    stage: "text-stage-shoot",
    tag: "monitoring",
    hour: 0,
  },
  {
    key: "idle",
    icon: ScissorsIcon,
    stage: "text-stage-edit",
    tag: "monitoring",
    hour: 12,
  },
] as const;

function Attention() {
  const { t } = useTranslation();
  const clock = useClock();
  return (
    <Card className="enter-rise gap-1 px-2 pbs-3.5 pbe-2" style={enterStyle(7)}>
      <CardHeader className="px-3">
        <CardTitle>{t("preview.attention.title")}</CardTitle>
        <Button
          variant="secondary"
          nativeButton={false}
          render={<a href="#attention" />}
        >
          {t("preview.attention.all")}
        </Button>
      </CardHeader>
      <ItemGroup>
        {attention.map((entry) => (
          <Item key={entry.key} render={<a href={`#${entry.key}`} />}>
            <IconChip aria-hidden="true" className={entry.stage}>
              <entry.icon />
            </IconChip>
            <ItemContent>
              <ItemTitle>
                {t(`preview.attention.${entry.key}`, {
                  time: clock(entry.hour),
                })}
              </ItemTitle>
              <ItemDescription>
                {t(`preview.attention.${entry.key}.detail`)}
              </ItemDescription>
            </ItemContent>
            <Badge>{t(`preview.nav.${entry.tag}`)}</Badge>
          </Item>
        ))}
      </ItemGroup>
    </Card>
  );
}

export function Board() {
  return (
    <>
      <Stats />
      <Timeline />
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,25rem),1fr))] gap-3">
        <DayChart />
        <Attention />
      </div>
    </>
  );
}
