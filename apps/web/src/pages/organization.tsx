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
  PageHeader,
  SegmentedControl,
  SegmentedControlItem,
} from "@mediaapp/ui";
import {
  type ErrorComponentProps,
  getRouteApi,
  useRouter,
} from "@tanstack/react-router";
import { type ReactNode, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Api } from "../api.ts";
import { errorMessage } from "../explain.ts";
import { deviceTimeZone } from "../time-zone.ts";
import { Failure } from "./entry.tsx";
import { SettingsHeader } from "./settings-nav.tsx";
import { Failed, Loading } from "./states.tsx";
import { TimeZoneChoice } from "./time-zone-choice.tsx";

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
