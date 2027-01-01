// The signed-in user's notification settings, `/account/notifications`
// (#92, #202): the types of every enabled module, each with a switch per
// channel; how email reaches them; and what they muted, each with "Remove".
// What the organization decided is shown as fixed, with a line that says so.
// The settings are the user's own, in this organization.
import {
  type ChannelSetting,
  EMAIL_FREQUENCIES,
  type Notification,
  OFFERED_EMAIL_FREQUENCIES,
  type OfferedEmailFrequency,
  notificationRoutes,
} from "@mediaapp/shared";
import {
  Button,
  EmptyState,
  Item,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
  PageHeader,
  SegmentedControl,
  SegmentedControlItem,
  Switch,
  buttonVariants,
  dateTimeFormat,
  useLocale,
} from "@mediaapp/ui";
import {
  type ErrorComponentProps,
  Link,
  getRouteApi,
  useRouter,
} from "@tanstack/react-router";
import { InboxIcon } from "lucide-react";
import { useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { type Api, ApiError } from "../api.ts";
import { errorMessage } from "../explain.ts";
import { loadPeople } from "../items/data.ts";
import { Failure } from "../pages/entry.tsx";
import { Failed, Loading } from "../pages/states.tsx";
import { notificationText } from "./data.ts";
import { type NotificationKinds, shownNotifications } from "./kinds.ts";
import { NotificationTable, type TypeRow, knownTypes } from "./table.tsx";

const route = getRouteApi("/account/notifications");

/** How many of the latest notifications name what was muted. */
const NAMING_LIMIT = 100;

/** A type with what is set for the user in each channel, by its id. */
interface TypeSetting extends TypeRow {
  settings: Readonly<Record<string, ChannelSetting>>;
}

/** A muted object, with the line of the latest notification about it. */
interface MuteSetting {
  groupKey: string;
  createdAt: string;
  /** The latest notification about it, when one is still kept. */
  latest?: Notification;
}

export interface NotificationSettingsData {
  channels: string[];
  emailFrequency: OfferedEmailFrequency;
  /** Whether the install can send email. */
  emailConfigured: boolean;
  types: TypeSetting[];
  mutes: MuteSetting[];
  people: ReadonlyMap<string, string>;
}

/** What the person chooses on the page. */
type Chosen = Pick<NotificationSettingsData, "types" | "emailFrequency">;
/** One choice, applied to the others. */
type Choose = (current: Chosen) => Chosen;

/**
 * The types the app can show, the mutes, and the latest notifications, so
 * that a mute is named by what it was about rather than by its key.
 */
export async function loadNotificationSettings(
  api: Api,
  kinds: NotificationKinds,
): Promise<NotificationSettingsData> {
  const [settings, mutes, latest, people] = await Promise.all([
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
    channels: settings.channels,
    emailFrequency: settings.emailFrequency,
    emailConfigured: settings.emailConfigured,
    types: knownTypes(kinds, settings.types),
    mutes: mutes.mutes.map((mute) => {
      const about = latest.find((n) => n.groupKey === mute.groupKey);
      return { ...mute, ...(about ? { latest: about } : {}) };
    }),
    people,
  };
}

/** The choices of how email reaches a person that can be made now. */
const isOffered = (option: unknown): option is OfferedEmailFrequency =>
  OFFERED_EMAIL_FREQUENCIES.some((offered) => offered === option);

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

/** One type in one channel: a switch, or a fixed one that says why. */
function SettingCell(props: {
  name: string;
  setting: ChannelSetting;
  onChange: (enabled: boolean) => void;
}) {
  const { t } = useTranslation();
  const reason = useId();
  const { enabled, fixed } = props.setting;
  // In the list of a small screen, the switches stand at the end.
  return (
    <div className="flex min-inline-0 items-center gap-3 max-lg:flex-row-reverse">
      <Switch
        aria-label={props.name}
        {...(fixed ? { "aria-describedby": reason } : {})}
        checked={enabled}
        readOnly={fixed}
        onCheckedChange={props.onChange}
      />
      {fixed ? (
        <p id={reason} className="text-xs text-muted-foreground">
          {t(
            enabled
              ? "app.notifications.settings.fixed.on"
              : "app.notifications.settings.fixed.off",
          )}
        </p>
      ) : null}
    </div>
  );
}

export function NotificationSettings(props: {
  data: NotificationSettingsData;
  api: Api;
  kinds: NotificationKinds;
  orgName: string | undefined;
  /** Reads the settings again; resolves once the page has them. */
  reload: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const locale = useLocale();
  const { api, kinds } = props;
  const { channels } = props.data;
  const typesId = useId();
  const emailId = useId();
  const comingId = useId();
  // What is saved, and the choices on their way, which the page shows on top
  // of it: one that fails is dropped, and what is saved shows again.
  const [saved, setSaved] = useState<Chosen>(props.data);
  const [pending, setPending] = useState<readonly Choose[]>([]);
  const { types, emailFrequency } = pending.reduce<Chosen>(
    (current, choose) => choose(current),
    saved,
  );
  const [mutes, setMutes] = useState(props.data.mutes);
  const [failure, setFailure] = useState<unknown>(null);
  const [shown, setShown] = useState(props.data);
  if (shown !== props.data) {
    setShown(props.data);
    setSaved(props.data);
    setMutes(props.data.mutes);
  }

  // One is saved after the other, so the last choice is the one that stays.
  const last = useRef<Promise<void>>(Promise.resolve());
  const save = (choose: Choose, call: () => Promise<unknown>) => {
    setFailure(null);
    setPending((current) => [...current, choose]);
    const settled = () =>
      setPending((current) => current.filter((one) => one !== choose));
    last.current = last.current.then(call).then(
      () => {
        setSaved(choose);
        settled();
      },
      async (error: unknown) => {
        settled();
        setFailure(error);
        // The organization may have changed its rules since the page opened.
        // The next choice waits, so what is read is never older than it.
        if (
          error instanceof ApiError &&
          error.code.startsWith("error.notification.")
        ) {
          await props.reload();
        }
      },
    );
  };

  const setEnabled = (type: string, channel: string, enabled: boolean) =>
    save(
      (current) => ({
        ...current,
        types: current.types.map((row) =>
          // One that has become fixed is not the person's to choose.
          row.type === type && !row.settings[channel]?.fixed
            ? {
                ...row,
                settings: {
                  ...row.settings,
                  [channel]: { enabled, fixed: false },
                },
              }
            : row,
        ),
      }),
      () =>
        api(notificationRoutes.setNotificationPreference, {
          params: { type, channel },
          body: { enabled },
        }),
    );

  const muteDay = (moment: string) =>
    dateTimeFormat(locale, { dateStyle: "medium" }).format(new Date(moment));

  return (
    <>
      <Header />
      {failure === null ? null : <Failure>{errorMessage(t, failure)}</Failure>}
      <section aria-labelledby={typesId} className="flex flex-col gap-3">
        <h2 id={typesId} className="text-base font-semibold">
          {t("app.notifications.settings.types")}
        </h2>
        {types.length === 0 ? (
          <EmptyState
            title={t("app.notifications.settings.types.empty.title")}
            description={t("app.notifications.settings.types.empty")}
          />
        ) : (
          <NotificationTable
            labelledBy={typesId}
            channels={channels}
            rows={types}
            cell={(row, channel, name) => {
              const setting = row.settings[channel];
              return setting ? (
                <SettingCell
                  name={name}
                  setting={setting}
                  onChange={(enabled) => setEnabled(row.type, channel, enabled)}
                />
              ) : null;
            }}
          />
        )}
      </section>
      {channels.includes("email") ? (
        <section className="flex flex-col gap-3">
          <div className="flex flex-col gap-0.5">
            <h2 id={emailId} className="text-base font-semibold">
              {t("app.notifications.email.title")}
            </h2>
            <p className="text-sm text-muted-foreground">
              {t("app.notifications.email.description")}
            </p>
            <p id={comingId} className="text-sm text-muted-foreground">
              {t("app.notifications.email.summaries_coming")}
            </p>
            {props.data.emailConfigured ? null : (
              <p className="text-sm text-muted-foreground">
                {t("app.notifications.email.not_configured")}
              </p>
            )}
          </div>
          <SegmentedControl
            aria-labelledby={emailId}
            aria-describedby={comingId}
            value={emailFrequency}
            onValueChange={(chosen) => {
              if (!isOffered(chosen) || chosen === emailFrequency) return;
              save(
                (current) => ({ ...current, emailFrequency: chosen }),
                () =>
                  api(notificationRoutes.setEmailFrequency, {
                    body: { emailFrequency: chosen },
                  }),
              );
            }}
            // The labels do not fit side by side on a small screen, so
            // there they are stacked.
            className="max-sm:grid-flow-row max-sm:rounded-3xl"
          >
            {EMAIL_FREQUENCIES.map((option) => (
              <SegmentedControlItem
                key={option}
                value={option}
                disabled={!isOffered(option)}
              >
                {t(`app.notifications.email.${option}`)}
              </SegmentedControlItem>
            ))}
          </SegmentedControl>
        </section>
      ) : null}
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
                            kinds,
                            mute.latest,
                            locale,
                            props.data.people,
                            props.orgName,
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
  const { api, notificationKinds, orgName } = route.useRouteContext();
  const router = useRouter();
  if (!api) return null;
  return (
    <NotificationSettings
      data={data}
      api={api}
      kinds={notificationKinds}
      orgName={orgName}
      reload={() => router.invalidate()}
    />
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
