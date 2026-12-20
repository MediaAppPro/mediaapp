// The signed-in user's notification settings, `/account/notifications`
// (#92, "Preferences"): the types of every enabled module, grouped by
// module, each with a switch, and what they muted, each with "Remove".
// Every type can be turned off. The settings are the user's own, in this
// organization.
import { type Notification, notificationRoutes } from "@mediaapp/shared";
import {
  Button,
  EmptyState,
  Item,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
  PageHeader,
  Switch,
  buttonVariants,
  dateTimeFormat,
  useLocale,
} from "@mediaapp/ui";
import {
  type ErrorComponentProps,
  Link,
  getRouteApi,
} from "@tanstack/react-router";
import { InboxIcon } from "lucide-react";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Api } from "../api.ts";
import { errorMessage } from "../explain.ts";
import { loadPeople } from "../items/data.ts";
import { Failure } from "../pages/entry.tsx";
import { Failed, Loading } from "../pages/states.tsx";
import { actorName, notificationText } from "./data.ts";
import {
  type NotificationKinds,
  kindOf,
  messagesOf,
  shownNotifications,
} from "./kinds.ts";

const route = getRouteApi("/account/notifications");

/** How many of the latest notifications name what was muted. */
const NAMING_LIMIT = 100;

/** A type the user can turn off or on, as the page lists it. */
interface TypeSetting {
  type: string;
  moduleId: string;
  /** The type within its module, for its label. */
  name: string;
  enabled: boolean;
}

/** A muted object, with the line of the latest notification about it. */
interface MuteSetting {
  groupKey: string;
  createdAt: string;
  /** The latest notification about it, when one is still kept. */
  latest?: Notification;
}

export interface NotificationSettingsData {
  types: TypeSetting[];
  mutes: MuteSetting[];
  people: ReadonlyMap<string, string>;
}

/**
 * The types the app can show, the mutes, and the latest notifications, so
 * that a mute is named by what it was about rather than by its key.
 */
export async function loadNotificationSettings(
  api: Api,
  kinds: NotificationKinds,
): Promise<NotificationSettingsData> {
  const [types, mutes, latest, people] = await Promise.all([
    api(notificationRoutes.listNotificationTypes),
    api(notificationRoutes.listMutes),
    api(notificationRoutes.listNotifications, {
      query: { filter: "all", limit: NAMING_LIMIT },
    }).then(
      (page) => shownNotifications(kinds, page.notifications),
      // The mutes are still listed, without what they were about.
      (): Notification[] => [],
    ),
    loadPeople(api),
  ]);
  return {
    types: types.types.flatMap((setting) => {
      const known = kindOf(kinds, setting);
      return known
        ? [
            {
              type: setting.type,
              moduleId: setting.moduleId,
              name: known.type,
              enabled: setting.enabled,
            },
          ]
        : [];
    }),
    mutes: mutes.mutes.map((mute) => {
      const about = latest.find((n) => n.groupKey === mute.groupKey);
      return { ...mute, ...(about ? { latest: about } : {}) };
    }),
    people,
  };
}

function Header() {
  const { t } = useTranslation();
  return (
    <PageHeader
      title={t("app.notifications.settings.title")}
      description={t("app.notifications.settings.description")}
    >
      <Link to="/inbox" className={buttonVariants({ variant: "secondary" })}>
        <InboxIcon aria-hidden="true" />
        {t("app.inbox.open")}
      </Link>
    </PageHeader>
  );
}

/** A type's row: its label and its switch. */
function TypeRow(props: {
  setting: TypeSetting;
  onChange: (enabled: boolean) => void;
}) {
  const { t } = useTranslation();
  const label = useId();
  const { moduleId, name } = props.setting;
  const { ns, prefix } = messagesOf(moduleId);
  return (
    <Item role="listitem">
      <ItemContent>
        <ItemTitle id={label} className="font-normal whitespace-normal">
          {t(`${prefix}.notifications.${name}.label`, { ns })}
        </ItemTitle>
      </ItemContent>
      <Switch
        aria-labelledby={label}
        checked={props.setting.enabled}
        onCheckedChange={props.onChange}
      />
    </Item>
  );
}

export function NotificationSettings(props: {
  data: NotificationSettingsData;
  api: Api;
  kinds: NotificationKinds;
}) {
  const { t } = useTranslation();
  const locale = useLocale();
  const { api, kinds } = props;
  const [types, setTypes] = useState(props.data.types);
  const [mutes, setMutes] = useState(props.data.mutes);
  const [failure, setFailure] = useState<unknown>(null);
  const [shown, setShown] = useState(props.data);
  if (shown !== props.data) {
    setShown(props.data);
    setTypes(props.data.types);
    setMutes(props.data.mutes);
  }

  const setEnabled = (type: string, enabled: boolean) =>
    setTypes((current) =>
      current.map((setting) =>
        setting.type === type ? { ...setting, enabled } : setting,
      ),
    );

  // Grouped by module, in the order the server lists them.
  const modules = [...new Set(types.map((setting) => setting.moduleId))];
  const muteDay = (moment: string) =>
    dateTimeFormat(locale, { dateStyle: "medium" }).format(new Date(moment));

  return (
    <>
      <Header />
      {failure === null ? null : <Failure>{errorMessage(t, failure)}</Failure>}
      <section className="flex flex-col gap-3">
        <h2 className="text-base font-semibold">
          {t("app.notifications.settings.types")}
        </h2>
        {modules.length === 0 ? (
          <EmptyState
            title={t("app.notifications.settings.types.empty.title")}
            description={t("app.notifications.settings.types.empty")}
          />
        ) : (
          modules.map((moduleId) => {
            const { ns, prefix } = messagesOf(moduleId);
            const name = t(`${prefix}.name`, { ns, defaultValue: moduleId });
            return (
              <div key={moduleId} className="flex flex-col gap-2">
                <h3 className="ps-1 text-sm font-semibold text-muted-foreground">
                  {name}
                </h3>
                <ItemGroup role="list" aria-label={name}>
                  {types
                    .filter((setting) => setting.moduleId === moduleId)
                    .map((setting) => (
                      <TypeRow
                        key={setting.type}
                        setting={setting}
                        onChange={(enabled) => {
                          setFailure(null);
                          setEnabled(setting.type, enabled);
                          api(notificationRoutes.setNotificationPreference, {
                            params: { type: setting.type },
                            body: { enabled },
                          }).then(
                            (saved) => setEnabled(saved.type, saved.enabled),
                            (error: unknown) => {
                              setEnabled(setting.type, !enabled);
                              setFailure(error);
                            },
                          );
                        }}
                      />
                    ))}
                </ItemGroup>
              </div>
            );
          })
        )}
      </section>
      <section className="flex flex-col gap-3">
        <div className="flex flex-col gap-0.5">
          <h2 className="text-base font-semibold">
            {t("app.notifications.settings.mutes")}
          </h2>
          <p className="text-sm text-muted-foreground">
            {t("app.notifications.settings.mutes.description")}
          </p>
        </div>
        {mutes.length === 0 ? (
          <EmptyState
            title={t("app.notifications.settings.mutes.empty.title")}
            description={t("app.notifications.settings.mutes.empty")}
          />
        ) : (
          <ItemGroup
            role="list"
            aria-label={t("app.notifications.settings.mutes")}
          >
            {mutes.map((mute) => (
              <Item key={mute.groupKey} role="listitem">
                <ItemContent>
                  <ItemTitle className="font-normal whitespace-normal">
                    <span>
                      {mute.latest
                        ? notificationText(
                            t,
                            kinds,
                            mute.latest,
                            actorName(
                              t,
                              props.data.people,
                              mute.latest.actorId,
                            ),
                          )
                        : t("app.notifications.settings.mutes.unnamed")}
                    </span>
                  </ItemTitle>
                  <ItemDescription>
                    {t("app.notifications.settings.mutes.since", {
                      day: muteDay(mute.createdAt),
                    })}
                  </ItemDescription>
                </ItemContent>
                <Button
                  variant="secondary"
                  onClick={() => {
                    setFailure(null);
                    api(notificationRoutes.removeMute, {
                      query: { groupKey: mute.groupKey },
                    }).then(
                      () =>
                        setMutes((current) =>
                          current.filter(
                            (other) => other.groupKey !== mute.groupKey,
                          ),
                        ),
                      (error: unknown) => setFailure(error),
                    );
                  }}
                >
                  {t("app.notifications.settings.mutes.remove")}
                </Button>
              </Item>
            ))}
          </ItemGroup>
        )}
      </section>
    </>
  );
}

/** The page at `/account/notifications`. */
export function NotificationSettingsPage() {
  const data = route.useLoaderData();
  const { api, notificationKinds } = route.useRouteContext();
  if (!api) return null;
  return (
    <NotificationSettings data={data} api={api} kinds={notificationKinds} />
  );
}

export function NotificationSettingsLoading() {
  return (
    <>
      <Header />
      <Loading />
    </>
  );
}

export function NotificationSettingsFailed({ error }: ErrorComponentProps) {
  return (
    <>
      <Header />
      <Failed error={error} />
    </>
  );
}
