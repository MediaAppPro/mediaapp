// Settings → Notifications, `/settings/notifications` (#202), for owners and
// admins: what the organization decides for each notification type in each
// channel, and when summaries are sent. A change is saved when it is made; what the server refuses is
// shown where it was chosen, and the choice goes back to what is saved.
import {
  NOTIFICATION_RULES,
  type NotificationRule,
  type NotificationSummaryTimes,
  type RouteResponse,
  notificationRoutes,
} from "@mediaapp/shared";
import {
  EmptyState,
  PageHeader,
  dateTimeFormat,
  useLocale,
} from "@mediaapp/ui";
import {
  type ErrorComponentProps,
  getRouteApi,
  useRouter,
} from "@tanstack/react-router";
import { useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Api } from "../api.ts";
import { errorMessage } from "../explain.ts";
import { Choice } from "../items/choice.tsx";
import type { NotificationKinds } from "../notifications/kinds.ts";
import { NotificationTable, knownTypes } from "../notifications/table.tsx";
import { deviceTimeZone } from "../time-zone.ts";
import { SettingsHeader } from "./settings-nav.tsx";
import { Failed, Loading } from "./states.tsx";
import { TimeZoneChoice } from "./time-zone-choice.tsx";

const route = getRouteApi("/settings/notifications");

export type NotificationRulesData = RouteResponse<
  typeof notificationRoutes.listNotificationRules
>;

/** The rules, for the types the app has words for. */
export async function loadNotificationRules(
  api: Api,
  kinds: NotificationKinds,
): Promise<NotificationRulesData> {
  const rules = await api(notificationRoutes.listNotificationRules);
  return { ...rules, types: knownTypes(kinds, rules.types) };
}

function Header() {
  const { t } = useTranslation();
  return (
    <SettingsHeader
      header={() => (
        <PageHeader
          title={t("app.notifications.rules.title")}
          description={t("app.notifications.rules.description")}
        />
      )}
    />
  );
}

/** What a cell shows besides what is saved. */
interface Change {
  /** The rule that is being saved. */
  saving?: NotificationRule;
  /** Why the last change was refused. */
  failure?: unknown;
}

function RuleCell(props: {
  name: string;
  rule: NotificationRule;
  change: Change;
  onChange: (rule: NotificationRule) => void;
}) {
  const { t } = useTranslation();
  const refusal = useId();
  const { change } = props;
  const failed = change.failure !== undefined;
  return (
    <div className="flex min-inline-0 flex-col items-start gap-1 max-lg:items-end">
      <Choice
        label={props.name}
        shortLabel={null}
        value={change.saving ?? props.rule}
        options={NOTIFICATION_RULES.map((rule) => ({
          value: rule,
          label: t(`app.notifications.rule.${rule}`),
        }))}
        invalid={failed}
        describedBy={failed ? refusal : undefined}
        hook="notification-rule"
        onChange={(value) => props.onChange(value as NotificationRule)}
      />
      {failed ? (
        <p
          id={refusal}
          role="alert"
          className="text-xs font-medium text-destructive"
        >
          {errorMessage(t, change.failure)}
        </p>
      ) : null}
    </div>
  );
}

/** The hours of a day, and a week's days from Monday, as ISO 8601 counts. */
const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7];

type SummaryChange = Partial<NotificationSummaryTimes>;

/** When the organization's summaries are sent: three choices in a row. */
function SummaryTimes(props: {
  times: NotificationSummaryTimes;
  onSet: (change: SummaryChange) => Promise<void>;
}) {
  const { t } = useTranslation();
  const locale = useLocale();
  const heading = useId();
  const zone = useId();
  const refusal = useId();
  const [pending, setPending] = useState<readonly SummaryChange[]>([]);
  /** The change that was refused last, and why. */
  const [refused, setRefused] = useState<
    { change: SummaryChange; failure: unknown } | undefined
  >(undefined);
  // What is saved, under the choices on their way.
  const times = pending.reduce<NotificationSummaryTimes>(
    (current, change) => ({ ...current, ...change }),
    props.times,
  );
  const last = useRef<Promise<void>>(Promise.resolve());
  const change = (mine: SummaryChange) => {
    setRefused(undefined);
    setPending((current) => [...current, mine]);
    const settled = () =>
      setPending((current) => current.filter((one) => one !== mine));
    last.current = last.current
      .then(() => props.onSet(mine))
      .then(settled, (error: unknown) => {
        settled();
        setRefused({ change: mine, failure: error });
      });
  };
  /** Ties the refusal to the choice it is about. */
  const refusalOf = (field: keyof NotificationSummaryTimes) => {
    const invalid = refused !== undefined && field in refused.change;
    return { invalid, describedBy: invalid ? refusal : undefined };
  };
  // A day in January 2024, whose first was a Monday, in UTC.
  const hourOf = dateTimeFormat(locale, {
    timeStyle: "short",
    timeZone: "UTC",
  });
  const weekdayOf = dateTimeFormat(locale, {
    weekday: "long",
    timeZone: "UTC",
  });
  return (
    <section aria-labelledby={heading} className="flex flex-col gap-3">
      <div className="flex flex-col gap-0.5">
        <h2 id={heading} className="text-base font-semibold">
          {t("app.notifications.summaries.title")}
        </h2>
        <p className="text-sm text-muted-foreground">
          {t("app.notifications.summaries.description")}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Choice
          label={t("app.notifications.summaries.hour")}
          value={String(times.hour)}
          options={HOURS.map((hour) => ({
            value: String(hour),
            label: hourOf.format(Date.UTC(2024, 0, 1, hour)),
          }))}
          {...refusalOf("hour")}
          hook="summary-hour"
          onChange={(value) => change({ hour: Number(value) })}
        />
        <TimeZoneChoice
          labelledBy={zone}
          label={t("app.organization.time_zone")}
          value={times.timeZone}
          device={deviceTimeZone()}
          {...refusalOf("timeZone")}
          onChange={(timeZone) => change({ timeZone })}
        />
        <Choice
          label={t("app.notifications.summaries.weekday")}
          value={String(times.weekday)}
          options={WEEKDAYS.map((weekday) => ({
            value: String(weekday),
            label: weekdayOf.format(Date.UTC(2024, 0, weekday)),
          }))}
          {...refusalOf("weekday")}
          hook="summary-weekday"
          onChange={(value) => change({ weekday: Number(value) })}
        />
      </div>
      {refused === undefined ? null : (
        <p
          id={refusal}
          role="alert"
          className="text-xs font-medium text-destructive"
        >
          {errorMessage(t, refused.failure)}
        </p>
      )}
    </section>
  );
}

export function NotificationRulesView(props: {
  data: NotificationRulesData;
  /** Saves one; resolves once the page shows what is saved. */
  onSet: (
    type: string,
    channel: string,
    rule: NotificationRule,
  ) => Promise<void>;
  /** The same for when summaries are sent. */
  onSetSummaries: (change: SummaryChange) => Promise<void>;
}) {
  const { t } = useTranslation();
  const heading = useId();
  const { channels, types } = props.data;
  const [changes, setChanges] = useState<ReadonlyMap<string, Change>>(
    new Map(),
  );
  // One is saved after the other, so the last choice for a cell is the one
  // that stays.
  const last = useRef<Promise<void>>(Promise.resolve());
  const change = (type: string, channel: string, rule: NotificationRule) => {
    const key = `${type} ${channel}`;
    const mine: Change = { saving: rule };
    setChanges((current) => new Map(current).set(key, mine));
    const settle = (result: Change) =>
      setChanges((current) =>
        // A later choice for the same cell is being saved.
        current.get(key) === mine ? new Map(current).set(key, result) : current,
      );
    last.current = last.current
      .then(() => props.onSet(type, channel, rule))
      .then(
        () => settle({}),
        (failure: unknown) => settle({ failure }),
      );
  };
  return (
    <>
      <Header />
      <section aria-labelledby={heading} className="flex flex-col gap-3">
        <div className="flex flex-col gap-2">
          <h2 id={heading} className="text-base font-semibold">
            {t("app.notifications.rules.table")}
          </h2>
          <dl className="grid gap-1 text-sm text-muted-foreground">
            {NOTIFICATION_RULES.map((rule) => (
              <div key={rule}>
                <dt className="inline font-medium text-foreground">
                  {t(`app.notifications.rule.${rule}`)}
                </dt>
                {": "}
                <dd className="inline">
                  {t(`app.notifications.rule.${rule}.help`)}
                </dd>
              </div>
            ))}
          </dl>
          {channels.includes("email") && !props.data.emailConfigured ? (
            <p className="text-sm text-muted-foreground">
              {t("app.notifications.email.not_configured")}
            </p>
          ) : null}
        </div>
        {types.length === 0 ? (
          <EmptyState
            title={t("app.notifications.settings.types.empty.title")}
            description={t("app.notifications.settings.types.empty")}
          />
        ) : (
          <NotificationTable
            labelledBy={heading}
            channels={channels}
            rows={types}
            cell={(row, channel, name) => (
              <RuleCell
                name={name}
                rule={row.rules[channel] ?? "off"}
                change={changes.get(`${row.type} ${channel}`) ?? {}}
                onChange={(rule) => change(row.type, channel, rule)}
              />
            )}
          />
        )}
      </section>
      {channels.includes("email") ? (
        <SummaryTimes
          times={props.data.summaries}
          onSet={props.onSetSummaries}
        />
      ) : null}
    </>
  );
}

/** The page at `/settings/notifications`. */
export function NotificationRulesPage() {
  const data = route.useLoaderData();
  const { api } = route.useRouteContext();
  const router = useRouter();
  if (!api) return null;
  return (
    <NotificationRulesView
      data={data}
      onSet={async (type, channel, rule) => {
        await api(notificationRoutes.setNotificationRule, {
          params: { type, channel },
          body: { rule },
        });
        await router.invalidate();
      }}
      onSetSummaries={async (change) => {
        await api(notificationRoutes.setSummaryTimes, { body: change });
        await router.invalidate();
      }}
    />
  );
}

export function NotificationRulesLoading() {
  return (
    <>
      <Header />
      <Loading />
    </>
  );
}

export function NotificationRulesFailed({ error }: ErrorComponentProps) {
  return (
    <>
      <Header />
      <Failed error={error} />
    </>
  );
}
