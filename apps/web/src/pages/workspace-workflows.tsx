// How each item type uses its workflow in one workspace (#173), on the
// workspace's page, for those who manage it. A change is saved when it is
// made; what the server refuses is shown at the type it is about, and the
// type goes back to what is saved.
import type { WorkflowMode } from "@mediaapp/shared";
import {
  Badge,
  Item,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@mediaapp/ui";
import { Link } from "@tanstack/react-router";
import { useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { errorMessage } from "../explain.ts";
import { Choice } from "../items/choice.tsx";
import { entryName } from "../items/data.ts";
import {
  type TypeSetting,
  modeOffers,
  withoutEffect,
} from "../workflow-admin.ts";

/** What a row shows besides what is saved. */
interface Change {
  /** The mode that is being saved. */
  saving?: WorkflowMode;
  /** Why the last change was refused. */
  failure?: unknown;
}

function TypeRow(props: {
  setting: TypeSetting;
  change: Change;
  /** The id of the line that says who can turn a workflow on. */
  note: string;
  onChange: (mode: WorkflowMode) => void;
}) {
  const { t } = useTranslation();
  const line = useId();
  const refusal = useId();
  const { setting, change } = props;
  const name = entryName(t, "type", setting.type);
  const failed = change.failure !== undefined;
  const described = [
    ...(setting.available ? [] : [line, props.note]),
    ...(failed ? [refusal] : []),
  ];
  return (
    <Item role="listitem" data-type-setting={setting.type.id}>
      <ItemContent className="gap-0.5">
        <ItemTitle className="flex items-center gap-2">
          <bdi className="min-inline-0 truncate">{name}</bdi>
          {setting.type.archivedAt === null ? null : (
            <Badge>{t("app.items.archived")}</Badge>
          )}
        </ItemTitle>
        {setting.available ? null : (
          <ItemDescription id={line} className="whitespace-normal">
            {t(
              withoutEffect(setting)
                ? "app.workspace.workflows.no_effect"
                : "app.workspace.workflows.off",
            )}
          </ItemDescription>
        )}
        {failed ? (
          <p
            id={refusal}
            role="alert"
            className="text-xs font-medium text-destructive"
          >
            {errorMessage(t, change.failure)}
          </p>
        ) : null}
      </ItemContent>
      {/* Never disabled, so that the keyboard reaches every type and stays
          where it is when a type can only be free from now on. */}
      <Choice
        label={name}
        shortLabel={null}
        value={change.saving ?? setting.mode}
        options={modeOffers(setting).map(({ mode, allowed }) => ({
          value: mode,
          label: t(`app.workspace.workflows.mode.${mode}`),
          disabled: !allowed,
        }))}
        invalid={failed}
        describedBy={described.length > 0 ? described.join(" ") : undefined}
        hook="mode"
        onChange={(value) => props.onChange(value as WorkflowMode)}
      />
    </Item>
  );
}

export function WorkspaceWorkflows(props: {
  settings: readonly TypeSetting[];
  /** Whether the viewer can turn a workflow on: they get the way there. */
  canTurnOn: boolean;
  /** Saves one; resolves once the page shows what is saved. */
  onSet: (typeId: string, mode: WorkflowMode) => Promise<void>;
}) {
  const { t } = useTranslation();
  const heading = useId();
  const note = useId();
  const [changes, setChanges] = useState<ReadonlyMap<string, Change>>(
    new Map(),
  );
  // One is saved after the other, so the last choice for a type is the one
  // that stays.
  const last = useRef<Promise<void>>(Promise.resolve());
  const change = (typeId: string, mode: WorkflowMode) => {
    const mine: Change = { saving: mode };
    setChanges((current) => new Map(current).set(typeId, mine));
    const settle = (result: Change) =>
      setChanges((current) =>
        // A later choice for the same type is being saved.
        current.get(typeId) === mine
          ? new Map(current).set(typeId, result)
          : current,
      );
    last.current = last.current
      .then(() => props.onSet(typeId, mode))
      .then(
        () => settle({}),
        (failure: unknown) => settle({ failure }),
      );
  };
  return (
    <section aria-labelledby={heading} className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h2 id={heading} className="text-base font-semibold">
          {t("app.workflows.title")}
        </h2>
        <p className="text-sm text-muted-foreground">
          {t("app.workspace.workflows.description")}
        </p>
        {props.settings.every(({ available }) => available) ? null : (
          <p className="text-sm text-muted-foreground">
            <span id={note}>{t("app.workspace.workflows.note")}</span>
            {props.canTurnOn ? (
              <>
                {" "}
                <Link
                  to="/settings/workflows"
                  className="font-medium text-foreground underline underline-offset-4"
                >
                  {t("app.workspace.workflows.open")}
                </Link>
              </>
            ) : null}
          </p>
        )}
      </div>
      <ItemGroup role="list" aria-labelledby={heading}>
        {props.settings.map((setting) => (
          <TypeRow
            key={setting.type.id}
            setting={setting}
            change={changes.get(setting.type.id) ?? {}}
            note={note}
            onChange={(mode) => change(setting.type.id, mode)}
          />
        ))}
      </ItemGroup>
    </section>
  );
}
