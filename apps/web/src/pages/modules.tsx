import {
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Item,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
  PageHeader,
  Switch,
  numberFormat,
  useLocale,
} from "@mediaapp/ui";
import {
  type ErrorComponentProps,
  getRouteApi,
  useRouter,
} from "@tanstack/react-router";
import { useContext, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { errorMessage } from "../explain.ts";
import {
  type HeldJobsAction,
  type ModuleState,
  decideHeldJobs,
  describeModule,
  setModuleEnabled,
} from "../module-admin.ts";
import { SessionRefresh } from "../refresh.ts";
import { Failure } from "./entry.tsx";
import { SettingsNav } from "./settings-nav.tsx";

const route = getRouteApi("/settings/modules");

function Header() {
  const { t } = useTranslation();
  return (
    <>
      <SettingsNav />
      <PageHeader
        title={t("app.modules.title")}
        description={t("app.modules.description")}
      />
    </>
  );
}

/** The work kept while a module was off, by what happens to it. */
function Parked({ parked }: { parked: ModuleState["parked"] }) {
  const { t } = useTranslation();
  const locale = useLocale();
  const parts = (["resume", "hold", "expire"] as const)
    .filter((policy) => parked[policy] > 0)
    .map(
      (policy) =>
        `${t(`app.modules.parked.${policy}`)} ${numberFormat(locale).format(parked[policy])}`,
    );
  if (parts.length === 0) return null;
  return (
    <ItemDescription>
      {t("app.modules.parked")} {parts.join(" · ")}
    </ItemDescription>
  );
}

/**
 * How much work is kept for a module right now, said before it is turned
 * off (module contract, section 7). It informs; it does not block.
 */
export function PendingWork({ parked }: { parked: ModuleState["parked"] }) {
  const { t } = useTranslation();
  const kept = (["hold", "resume", "expire"] as const).filter(
    (policy) => parked[policy] > 0,
  );
  if (kept.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        {t("app.modules.pending.none")}
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-1 text-sm">
      <p>{t("app.modules.pending")}</p>
      <ul className="list-disc ps-5">
        {kept.map((policy) => (
          <li key={policy}>
            {t(`app.modules.pending.${policy}`, { count: parked[policy] })}
          </li>
        ))}
      </ul>
    </div>
  );
}

function ModuleRow(props: {
  module: ModuleState;
  busy: boolean;
  onSwitch: (enabled: boolean) => void;
  onDecide: (action: HeldJobsAction) => void;
}) {
  const { t } = useTranslation();
  const title = useId();
  const { module, busy } = props;
  const { name, description } = describeModule(t, module.id);
  return (
    <div role="listitem">
      <Item className="flex-wrap">
        <ItemContent>
          <ItemTitle id={title}>{name}</ItemTitle>
          {description ? (
            <ItemDescription>{description}</ItemDescription>
          ) : null}
          <Parked parked={module.parked} />
        </ItemContent>
        {/* Held jobs run only on an explicit decision, once the module is on. */}
        {module.enabled && module.parked.hold > 0 ? (
          <>
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => props.onDecide("release")}
            >
              {t("app.modules.held.release")}
            </Button>
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => props.onDecide("discard")}
            >
              {t("app.modules.held.discard")}
            </Button>
          </>
        ) : null}
        <Switch
          aria-labelledby={title}
          checked={module.enabled}
          disabled={busy}
          onCheckedChange={props.onSwitch}
        />
      </Item>
    </div>
  );
}

/** What is asked before it is done: turning a module off, discarding jobs. */
type Question = { kind: "off" | "discard"; module: ModuleState };

/**
 * The installed modules with a switch each. Turning one on is done at once;
 * turning one off, and discarding held jobs, ask first. Each handler rejects
 * with what the server answered.
 */
export function ModuleList(props: {
  modules: readonly ModuleState[];
  onSwitch: (moduleId: string, enabled: boolean) => Promise<void>;
  onDecide: (moduleId: string, action: HeldJobsAction) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [failure, setFailure] = useState<unknown>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [question, setQuestion] = useState<Question | null>(null);
  // Kept while the dialog closes, so its words do not vanish first.
  const [asked, setAsked] = useState<Question | null>(null);

  const run = (moduleId: string, step: () => Promise<void>) => {
    setFailure(null);
    setBusy(moduleId);
    step()
      .catch((error: unknown) => setFailure(error))
      .finally(() => setBusy(null));
  };
  const ask = (next: Question) => {
    setAsked(next);
    setQuestion(next);
  };
  const confirm = () => {
    if (!question) return;
    const { kind, module } = question;
    setQuestion(null);
    run(module.id, () =>
      kind === "off"
        ? props.onSwitch(module.id, false)
        : props.onDecide(module.id, "discard"),
    );
  };

  const name = asked ? describeModule(t, asked.module.id).name : "";
  return (
    <>
      <Header />
      {failure ? <Failure>{errorMessage(t, failure)}</Failure> : null}
      {props.modules.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("app.modules.none")}</p>
      ) : (
        <ItemGroup role="list" aria-busy={busy !== null}>
          {props.modules.map((module) => (
            <ModuleRow
              key={module.id}
              module={module}
              busy={busy !== null}
              onSwitch={(enabled) =>
                enabled
                  ? run(module.id, () => props.onSwitch(module.id, true))
                  : ask({ kind: "off", module })
              }
              onDecide={(action) =>
                action === "discard"
                  ? ask({ kind: "discard", module })
                  : run(module.id, () => props.onDecide(module.id, action))
              }
            />
          ))}
        </ItemGroup>
      )}
      <Dialog
        open={question !== null}
        onOpenChange={(open) => {
          if (!open) setQuestion(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {t(`app.modules.${asked?.kind ?? "off"}.title`, { name })}
            </DialogTitle>
            <DialogDescription>
              {t(`app.modules.${asked?.kind ?? "off"}.description`)}
            </DialogDescription>
          </DialogHeader>
          {asked?.kind === "off" ? (
            <PendingWork parked={asked.module.parked} />
          ) : null}
          <DialogFooter>
            <DialogClose render={<Button variant="secondary" />}>
              {t("app.modules.cancel")}
            </DialogClose>
            <Button variant="destructive" onClick={confirm}>
              {t(`app.modules.${asked?.kind ?? "off"}.confirm`)}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** The modules page: the list, with its changes sent to the server. */
export function ModulesPage() {
  const modules = route.useLoaderData();
  const { api } = route.useRouteContext();
  const router = useRouter();
  const refresh = useContext(SessionRefresh);
  if (!api) return null;
  return (
    <ModuleList
      modules={modules}
      onSwitch={async (moduleId, enabled) => {
        await setModuleEnabled(api, moduleId, enabled);
        // The navigation and the routes come from the session: read it
        // again, so they match without a page reload. From here the change
        // has gone through, and nothing below reports it as refused.
        await (refresh ? refresh() : router.invalidate());
      }}
      onDecide={async (moduleId, action) => {
        await decideHeldJobs(api, moduleId, action);
        await router.invalidate();
      }}
    />
  );
}

/** Shown while the list takes long to arrive. */
export function ModulesLoading() {
  const { t } = useTranslation();
  return (
    <>
      <Header />
      <p role="status" className="text-sm text-muted-foreground">
        {t("app.loading")}
      </p>
    </>
  );
}

/** Shown when the list could not be read. */
export function ModulesFailed({ error }: ErrorComponentProps) {
  const { t } = useTranslation();
  const router = useRouter();
  return (
    <>
      <Header />
      <Failure>{errorMessage(t, error)}</Failure>
      <div>
        <Button variant="secondary" onClick={() => void router.invalidate()}>
          {t("app.retry")}
        </Button>
      </div>
    </>
  );
}
