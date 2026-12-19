// Settings → Organization, `/settings/organization` (#105, section 7), for
// owners and admins: the organization's time zone and default language.
// Each is saved as soon as it is chosen, as on the profile page.
import {
  LOCALES,
  type Locale,
  type OrganizationSettings,
  organizationSettingsRoutes,
} from "@mediaapp/shared";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Input,
  PageHeader,
  SegmentedControl,
  SegmentedControlItem,
  dateTimeFormat,
  useLocale,
} from "@mediaapp/ui";
import {
  type ErrorComponentProps,
  getRouteApi,
  useRouter,
} from "@tanstack/react-router";
import { CheckIcon, ChevronDownIcon } from "lucide-react";
import { type ReactNode, useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Api } from "../api.ts";
import { errorMessage } from "../explain.ts";
import { autoDirection } from "../items/labels.ts";
import { deviceTimeZone } from "../time-zone.ts";
import { Failure } from "./entry.tsx";
import { SettingsHeader } from "./settings-nav.tsx";
import { Failed, Loading } from "./states.tsx";

const route = getRouteApi("/settings/organization");

/** What the page changes: one setting or both. */
export type OrganizationPatch = Partial<OrganizationSettings>;

export function readOrganizationSettings(
  api: Api,
): Promise<OrganizationSettings> {
  return api(organizationSettingsRoutes.getOrganizationSettings);
}

export function saveOrganizationSettings(
  api: Api,
  patch: OrganizationPatch,
): Promise<OrganizationSettings> {
  return api(organizationSettingsRoutes.updateOrganizationSettings, {
    body: patch,
  });
}

/**
 * The time zones on offer: the runtime's IANA names, with UTC and the one
 * saved, which a runtime may leave out of its list.
 */
export function timeZones(
  saved: string,
  supported: () => readonly string[] = () => Intl.supportedValuesOf("timeZone"),
): string[] {
  let names: readonly string[] = [];
  try {
    names = supported();
  } catch {
    // A runtime without the list offers what is known.
  }
  return [...new Set(["UTC", saved, ...names])].sort((a, b) =>
    a === "UTC" ? -1 : b === "UTC" ? 1 : a.localeCompare(b),
  );
}

/**
 * The device's time zone to offer at the top of the list, or undefined:
 * it is offered only while it is in the list and is not the one chosen.
 */
export function deviceChoice(
  zones: readonly string[],
  chosen: string,
  device: string | undefined,
): string | undefined {
  return device !== undefined && device !== chosen && zones.includes(device)
    ? device
    : undefined;
}

/** A time zone as people read it: `America/New York`. */
export const zoneLabel = (zone: string) => zone.replaceAll("_", " ");

/** The zones whose name holds every word of `query`, in any case. */
export function matchingZones(
  zones: readonly string[],
  query: string,
): string[] {
  const words = query
    .toLocaleLowerCase()
    .replaceAll("_", " ")
    .split(/[\s/]+/)
    .filter(Boolean);
  return zones.filter((zone) => {
    const name = zoneLabel(zone).toLocaleLowerCase();
    return words.every((word) => name.includes(word));
  });
}

/** The zone's offset from UTC now, in the language shown: `GMT+3`. */
function offsetOf(locale: string, zone: string): string {
  try {
    return (
      dateTimeFormat(locale, {
        timeZone: zone,
        timeZoneName: "shortOffset",
      })
        .formatToParts(new Date())
        .find((part) => part.type === "timeZoneName")?.value ?? ""
    );
  } catch {
    return "";
  }
}

function Header() {
  const { t } = useTranslation();
  return (
    <SettingsHeader
      header={() => (
        <PageHeader
          title={t("app.organization.title")}
          description={t("app.organization.description")}
        />
      )}
    />
  );
}

/** A part of the page: its heading, a line under it, and its control. */
function Part(props: {
  id: string;
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <section aria-labelledby={props.id} className="flex flex-col gap-3">
      <div className="flex flex-col gap-0.5">
        <h2 id={props.id} className="text-base font-semibold">
          {props.title}
        </h2>
        <p className="text-sm text-muted-foreground">{props.description}</p>
      </div>
      {props.children}
    </section>
  );
}

/**
 * The time zone: a button that names it and opens the list, searched by
 * any part of a name, as a dialog or, below 1024px, a sheet.
 */
function TimeZoneChoice(props: {
  labelledBy: string;
  value: string;
  disabled: boolean;
  /** The device's time zone, offered first (see `deviceChoice`). */
  device: string | undefined;
  onChange: (zone: string) => void;
}) {
  const { t } = useTranslation();
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const zones = useMemo(() => timeZones(props.value), [props.value]);
  const shown = open ? matchingZones(zones, query) : [];
  // Offered above the list while nothing is searched.
  const device =
    query.trim() === ""
      ? deviceChoice(zones, props.value, props.device)
      : undefined;
  const offset = (zone: string) => offsetOf(locale, zone);
  const choose = (zone: string) => {
    setOpen(false);
    if (zone !== props.value) props.onChange(zone);
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setQuery("");
      }}
    >
      <Button
        variant="secondary"
        disabled={props.disabled}
        aria-labelledby={`${props.labelledBy} ${props.labelledBy}-value`}
        className="max-inline-full self-start"
        data-time-zone
        onClick={() => setOpen(true)}
      >
        <span id={`${props.labelledBy}-value`} className="flex min-inline-0">
          <bdi className="truncate">{zoneLabel(props.value)}</bdi>
        </span>
        <span className="text-muted-foreground">
          <bdi>{offset(props.value)}</bdi>
        </span>
        <ChevronDownIcon aria-hidden="true" />
      </Button>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("app.organization.time_zone")}</DialogTitle>
          <DialogDescription>
            {t("app.organization.time_zone.choose")}
          </DialogDescription>
        </DialogHeader>
        <Input
          autoFocus
          enterKeyHint="search"
          {...autoDirection(query)}
          data-time-zone-search
          autoComplete="off"
          spellCheck={false}
          aria-label={t("app.organization.time_zone.search")}
          placeholder={t("app.organization.time_zone.search")}
          value={query}
          onChange={(event) => setQuery(event.currentTarget.value)}
        />
        <div className="-mx-2 max-block-80 overflow-y-auto">
          {device === undefined ? null : (
            <button
              type="button"
              data-device-time-zone
              className="flex min-block-11 inline-full items-center gap-3 rounded-2xl px-4 py-1.5 text-start text-sm transition-colors duration-base ease-out hover:bg-tint focus-visible:bg-tint focus-visible:outline-none"
              onClick={() => choose(device)}
            >
              <span className="flex min-inline-0 flex-1 flex-col">
                <span className="font-medium">
                  {t("app.organization.time_zone.device")}
                </span>
                <span className="truncate text-muted-foreground">
                  <bdi>{zoneLabel(device)}</bdi>
                </span>
              </span>
              <bdi className="text-muted-foreground">{offset(device)}</bdi>
            </button>
          )}
          {shown.length === 0 ? (
            <p
              role="status"
              className="px-4 py-3 text-sm text-muted-foreground"
            >
              {t("app.organization.time_zone.none")}
            </p>
          ) : (
            <ul
              aria-label={t("app.organization.time_zone")}
              className="flex flex-col"
            >
              {shown.map((zone) => {
                const current = zone === props.value;
                return (
                  <li key={zone}>
                    <button
                      type="button"
                      aria-current={current ? "true" : undefined}
                      className="flex min-block-11 inline-full items-center gap-3 rounded-2xl px-4 text-start text-sm transition-colors duration-base ease-out hover:bg-tint focus-visible:bg-tint focus-visible:outline-none aria-[current=true]:font-medium"
                      onClick={() => choose(zone)}
                    >
                      {/* Aligned with the page, as names in Latin are. */}
                      <span className="min-inline-0 flex-1 truncate">
                        <bdi>{zoneLabel(zone)}</bdi>
                      </span>
                      <bdi className="text-muted-foreground">
                        {offset(zone)}
                      </bdi>
                      <CheckIcon
                        aria-hidden="true"
                        className={
                          current
                            ? "block-4 inline-4"
                            : "invisible block-4 inline-4"
                        }
                      />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** The page's content. `save` rejects with what the server answered. */
export function OrganizationView(props: {
  settings: OrganizationSettings;
  save: (patch: OrganizationPatch) => Promise<OrganizationSettings>;
  /** The device's time zone; by default the browser's. */
  device?: string | undefined;
}) {
  const { t } = useTranslation();
  const zoneId = useId();
  const languageId = useId();
  // What is shown: the saved settings, or the choice being saved.
  const [settings, setSettings] = useState(props.settings);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);
  const save = (patch: OrganizationPatch) => {
    const before = settings;
    setSettings({ ...settings, ...patch });
    setFailure(null);
    setSaved(false);
    setBusy(true);
    props
      .save(patch)
      .then((next) => {
        setSettings(next);
        setSaved(true);
      })
      .catch((error: unknown) => {
        setSettings(before);
        setFailure(error);
      })
      .finally(() => setBusy(false));
  };
  return (
    <>
      <Header />
      {failure === null ? null : <Failure>{errorMessage(t, failure)}</Failure>}
      <Part
        id={zoneId}
        title={t("app.organization.time_zone")}
        description={t("app.organization.time_zone.help")}
      >
        <TimeZoneChoice
          labelledBy={zoneId}
          value={settings.timeZone}
          disabled={busy}
          device={"device" in props ? props.device : deviceTimeZone()}
          onChange={(timeZone) => save({ timeZone })}
        />
      </Part>
      <Part
        id={languageId}
        title={t("app.organization.language")}
        description={t("app.organization.language.help")}
      >
        <SegmentedControl
          aria-labelledby={languageId}
          value={settings.defaultLanguage}
          onValueChange={(value) => {
            if (busy || value === settings.defaultLanguage) return;
            save({ defaultLanguage: value as Locale });
          }}
          className="grid inline-full max-inline-md"
        >
          {LOCALES.map((option) => (
            <SegmentedControlItem key={option} value={option} lang={option}>
              {t(`app.language.${option}`)}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
      </Part>
      <p role="status" className="text-sm text-muted-foreground">
        {saved && !busy ? t("app.organization.saved") : null}
      </p>
    </>
  );
}

/** The page at `/settings/organization`. */
export function OrganizationPage() {
  const settings = route.useLoaderData();
  const { api } = route.useRouteContext();
  const router = useRouter();
  if (!api) return null;
  return (
    <OrganizationView
      settings={settings}
      save={async (patch) => {
        const next = await saveOrganizationSettings(api, patch);
        void router.invalidate();
        return next;
      }}
    />
  );
}

export function OrganizationLoading() {
  return (
    <>
      <Header />
      <Loading />
    </>
  );
}

export function OrganizationFailed({ error }: ErrorComponentProps) {
  return (
    <>
      <Header />
      <Failed error={error} />
    </>
  );
}
