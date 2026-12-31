// Settings → Notifications, `/settings/notifications` (#202), for owners and
// admins: what the organization decides for each notification type in each
// channel. A change is saved when it is made; what the server refuses is
// shown where it was chosen, and the choice goes back to what is saved.
import {
  NOTIFICATION_RULES,
  type NotificationRule,
  type RouteResponse,
  notificationRoutes,
} from "@mediaapp/shared";
import { EmptyState, PageHeader } from "@mediaapp/ui";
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
import { SettingsHeader } from "./settings-nav.tsx";
import { Failed, Loading } from "./states.tsx";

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

export function NotificationRulesView(props: {
  data: NotificationRulesData;
  /** Saves one; resolves once the page shows what is saved. */
  onSet: (
    type: string,
    channel: string,
    rule: NotificationRule,
  ) => Promise<void>;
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
