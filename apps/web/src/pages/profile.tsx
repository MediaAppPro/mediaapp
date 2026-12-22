// The signed-in person's profile, `/account/profile` (#50): their name, and
// the language and colour scheme that follow them to every device they sign
// in on. The name is saved with its button; a language or a colour scheme
// applies and is saved as soon as it is chosen, as in the account menu.
import {
  LOCALES,
  type Locale,
  type Profile,
  profileRoutes,
} from "@mediaapp/shared";
import {
  Button,
  FieldGroup,
  Item,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
  PageHeader,
  SegmentedControl,
  SegmentedControlItem,
  useLocale,
} from "@mediaapp/ui";
import { useForm } from "@tanstack/react-form";
import { type ErrorComponentProps, getRouteApi } from "@tanstack/react-router";
import {
  type ReactNode,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import type { Api } from "../api.ts";
import { checkForm, errorMessage } from "../explain.ts";
import { useChooseLocale } from "../language.ts";
import { loadPeople } from "../items/data.ts";
import type { Theme } from "../preferences.ts";
import { ProfileSaver, type SaveProfile } from "../profile-saver.ts";
import { useSettingsTabs } from "../settings-tabs.ts";
import { useThemeChoice } from "../shell/theme-choice.ts";
import { type TeamSummary, myTeams } from "../team-admin.ts";
import { Failure } from "./entry.tsx";
import { Failed, Loading } from "./states.tsx";
import { leadNames } from "./teams.tsx";
import { TextField, focusFirstRefused } from "./text-field.tsx";

const route = getRouteApi("/account/profile");

/** The colour schemes in the order the page offers them, as the sheet does. */
const APPEARANCES: readonly Theme[] = ["light", "dark", "system"];

function Header() {
  const { t } = useTranslation();
  return (
    <PageHeader
      title={t("app.profile.title")}
      description={t("app.profile.description")}
    />
  );
}

/** A part of the page: its heading, a line under it, and its controls. */
function Part(props: {
  title: string;
  description?: string;
  id?: string;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-col gap-0.5">
        <h2 id={props.id} className="text-base font-semibold">
          {props.title}
        </h2>
        {props.description ? (
          <p className="text-sm text-muted-foreground">{props.description}</p>
        ) : null}
      </div>
      {props.children}
    </section>
  );
}

/** A choice of one, as a segmented control named by its part's heading. */
function Choice<T extends string>(props: {
  labelledBy: string;
  value: T;
  options: readonly T[];
  name: (option: T) => string;
  lang?: (option: T) => string;
  onChange: (value: T) => void;
}) {
  return (
    <SegmentedControl
      aria-labelledby={props.labelledBy}
      value={props.value}
      onValueChange={(value) => props.onChange(value as T)}
      className="grid inline-full max-inline-md"
    >
      {props.options.map((option) => (
        <SegmentedControlItem
          key={option}
          value={option}
          {...(props.lang ? { lang: props.lang(option) } : {})}
        >
          {props.name(option)}
        </SegmentedControlItem>
      ))}
    </SegmentedControl>
  );
}

/** The name: trimmed, 1 to 100 characters, as the route checks it. */
function NameForm(props: { profile: Profile; save: SaveProfile }) {
  const { t } = useTranslation();
  const element = useRef<HTMLFormElement>(null);
  const [failure, setFailure] = useState<unknown>(null);
  // Said once it is saved, until the name is edited again.
  const [saved, setSaved] = useState(false);
  // The name as last saved, as the form's default: a form given other
  // defaults on a later render goes back to them, here the loaded name.
  const [savedName, setSavedName] = useState(props.profile.name);
  const form = useForm({
    defaultValues: { name: savedName },
    validators: {
      // The same schema the request is checked against.
      onSubmit: ({ value }) =>
        checkForm(profileRoutes.updateProfile.schema.body, value),
    },
    onSubmitInvalid: ({ formApi }) =>
      focusFirstRefused(element.current, formApi, ["name"]),
    onSubmit: async ({ value, formApi }) => {
      setFailure(null);
      try {
        const profile = await props.save({ name: value.name });
        setSavedName(profile.name);
        formApi.reset({ name: profile.name });
        setSaved(true);
      } catch (error) {
        setFailure(error);
      }
    },
  });

  return (
    <form
      ref={element}
      noValidate
      className="flex max-inline-md flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        void form.handleSubmit();
      }}
    >
      {failure === null ? null : <Failure>{errorMessage(t, failure)}</Failure>}
      <FieldGroup>
        <form.Field name="name">
          {(field) => (
            <TextField
              field={field}
              label={t("app.profile.name")}
              description={t("app.profile.name.help")}
              autoComplete="name"
              onValue={() => setSaved(false)}
            />
          )}
        </form.Field>
        <div className="flex flex-col gap-1 ps-4">
          <span className="text-sm font-medium">{t("app.profile.email")}</span>
          {/* Aligned with the page; the address itself reads left to right. */}
          <span className="text-sm break-all text-muted-foreground">
            <bdi>{props.profile.email}</bdi>
          </span>
        </div>
      </FieldGroup>
      <div className="flex flex-wrap items-center gap-3">
        <form.Subscribe selector={(state) => state.isSubmitting}>
          {(submitting) => (
            <Button type="submit" disabled={submitting} aria-busy={submitting}>
              {t(submitting ? "app.profile.saving" : "app.profile.save")}
            </Button>
          )}
        </form.Subscribe>
        <p role="status" className="text-sm text-muted-foreground">
          {saved ? t("app.profile.saved") : null}
        </p>
      </div>
    </form>
  );
}

export function ProfileView(props: { profile: Profile; save: SaveProfile }) {
  const { t } = useTranslation();
  const locale = useLocale();
  const languageId = useId();
  const appearanceId = useId();
  // The profile did not take a choice: it is shown until the app loads again.
  const [unsaved, setUnsaved] = useState<unknown>(null);
  // The chosen language's messages did not arrive: it is not shown.
  const [languageFailed, setLanguageFailed] = useState(false);
  const chooseLocale = useChooseLocale(setUnsaved);
  const [theme, chooseTheme] = useThemeChoice(setUnsaved);

  return (
    <>
      <Header />
      {unsaved === null ? null : (
        <Failure>
          <span className="block font-medium">{t("app.profile.unsaved")}</span>
          {errorMessage(t, unsaved)}
        </Failure>
      )}
      <Part title={t("app.profile.account")}>
        <NameForm profile={props.profile} save={props.save} />
      </Part>
      <Part
        id={languageId}
        title={t("app.language.label")}
        description={t("app.profile.language.help")}
      >
        <Choice
          labelledBy={languageId}
          value={locale}
          options={LOCALES}
          name={(option) => t(`app.language.${option}`)}
          lang={(option) => option}
          onChange={(next: Locale) => {
            setUnsaved(null);
            setLanguageFailed(false);
            void chooseLocale(next).then((changed) =>
              setLanguageFailed(!changed),
            );
          }}
        />
        {languageFailed ? <Failure>{t("app.language.failed")}</Failure> : null}
      </Part>
      <Part
        id={appearanceId}
        title={t("app.theme.label")}
        description={t("app.profile.theme.help")}
      >
        <Choice
          labelledBy={appearanceId}
          value={theme}
          options={APPEARANCES}
          name={(option) => t(`app.theme.${option}`)}
          onChange={(next) => {
            setUnsaved(null);
            chooseTheme(next);
          }}
        />
      </Part>
    </>
  );
}

/** The teams someone is in, each with its leads; nothing without any. */
export function MyTeams(props: {
  teams: readonly TeamSummary[];
  people: ReadonlyMap<string, string>;
}) {
  const { t } = useTranslation();
  const locale = useLocale();
  if (props.teams.length === 0) return null;
  return (
    <Part
      title={t("app.profile.teams")}
      description={t("app.profile.teams.help")}
    >
      <ItemGroup role="list" className="max-inline-md">
        {props.teams.map((team) => (
          <Item key={team.id} role="listitem">
            <ItemContent>
              <ItemTitle>
                <bdi>{team.name}</bdi>
              </ItemTitle>
              <ItemDescription>
                {team.leadIds.length === 0
                  ? t("app.teams.no_lead")
                  : t("app.profile.teams.led_by", {
                      leads: leadNames(t, locale, team.leadIds, props.people),
                    })}
              </ItemDescription>
            </ItemContent>
          </Item>
        ))}
      </ItemGroup>
    </Part>
  );
}

/**
 * Reads the person's teams once the page is there, which does not wait for
 * them. Nothing is shown until they are known, so that someone in no team
 * never sees the section come and go.
 */
function OwnTeams(props: { api: Api; userId: string }) {
  const { t } = useTranslation();
  const { api, userId } = props;
  const [teams, setTeams] = useState<TeamSummary[]>([]);
  const [people, setPeople] = useState<ReadonlyMap<string, string>>(new Map());
  const [failure, setFailure] = useState<unknown>(null);
  useEffect(() => {
    let left = false;
    Promise.all([myTeams(api, userId), loadPeople(api)]).then(
      ([mine, names]) => {
        if (left) return;
        setPeople(names);
        setTeams(mine);
      },
      (error: unknown) => {
        if (!left) setFailure(error);
      },
    );
    return () => {
      left = true;
    };
  }, [api, userId]);
  if (failure !== null) {
    return (
      <Part title={t("app.profile.teams")}>
        <Failure>{errorMessage(t, failure)}</Failure>
      </Part>
    );
  }
  return <MyTeams teams={teams} people={people} />;
}

/** The page at `/account/profile`. */
export function ProfilePage() {
  const profile = route.useLoaderData();
  const { api, user } = route.useRouteContext();
  const save = useContext(ProfileSaver);
  // Someone who is shown the settings has every team there.
  const settings = useSettingsTabs().length > 0;
  if (!save) return null;
  return (
    <>
      <ProfileView profile={profile} save={save} />
      {api && user && !settings ? (
        <OwnTeams api={api} userId={user.id} />
      ) : null}
    </>
  );
}

export function ProfileLoading() {
  return (
    <>
      <Header />
      <Loading />
    </>
  );
}

export function ProfileFailed({ error }: ErrorComponentProps) {
  return (
    <>
      <Header />
      <Failed error={error} />
    </>
  );
}
