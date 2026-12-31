// One step of a workflow definition while it is edited (#173): its place in
// the order, its settings, who does it and where an approval returns to.
// What the server refused is said next to the part it is about.
import {
  type StepSettingField,
  WORKFLOW_EXCEPTIONS_MAX,
  WORKFLOW_STEP_NAME_MAX,
  type WorkflowStepTypeInfo,
} from "@mediaapp/shared";
import {
  Button,
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  Input,
  Switch,
  Textarea,
} from "@mediaapp/ui";
import type { TFunction } from "i18next";
import {
  ArrowDownIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  ArrowUpIcon,
  PlusIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { useId, useRef } from "react";
import { useTranslation } from "react-i18next";
import { issueMessage } from "../explain.ts";
import { Choice, type ChoiceOption, NONE } from "../items/choice.tsx";
import { offered } from "../items/data.ts";
import { autoDirection } from "../items/labels.ts";
import {
  APPROVE,
  CREATE,
  type DraftStep,
  type PerformerKind,
  type StepPart,
  type StepProblem,
  type WorkflowPageData,
  performerKinds,
  stepName,
  stepText,
  typeName,
} from "../workflow-admin.ts";
import { isolate } from "../workspace-admin.ts";

/** From this length on, a text setting is written in a few lines. */
const LONG_TEXT = 200;

/** Arabic keyboards may type Arabic numbers; they are shown in Latin. */
const latinDigits = (text: string) =>
  text
    .replace(/[٠-٩۰-۹]/g, (digit) => String(digit.charCodeAt(0) & 15))
    .replace("٫", ".");

/** The sentence for a problem. */
export function problemText(
  t: TFunction,
  { code, issue }: StepProblem,
): string {
  if (issue) {
    // Nothing but spaces was filled in.
    const empty = issue.code === "too_short" && issue.minimum === 1;
    return issueMessage(t, empty ? { ...issue, code: "missing" } : issue);
  }
  return t(`app.workflow.problem.${code}`, {
    defaultValue: t("app.error.general"),
  });
}

/** Why a part of a step was refused, under it. */
function Problems(props: { id: string; problems: readonly StepProblem[] }) {
  const { t } = useTranslation();
  if (props.problems.length === 0) return null;
  return (
    <div
      id={props.id}
      data-problem
      className="flex flex-col gap-1 text-sm font-medium text-destructive"
    >
      {props.problems.map((problem) => (
        <p key={problem.code}>{problemText(t, problem)}</p>
      ))}
    </div>
  );
}

/** The control of one setting, as its kind asks. */
function SettingControl(props: {
  field: StepSettingField;
  stepType: WorkflowStepTypeInfo;
  value: unknown;
  problem: StepProblem | undefined;
  onChange: (value: unknown) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const { field, stepType, value, problem } = props;
  const label = stepText(t, stepType, field.name);
  const error = problem ? problemText(t, problem) : null;
  const optional = !field.required && field.default === undefined;
  const text = typeof value === "string" ? value : "";

  if (field.kind === "text" && (field.maxLength ?? 0) <= LONG_TEXT) {
    return (
      <Field name={field.name} invalid={error !== null}>
        <FieldLabel>{label}</FieldLabel>
        <Input
          type="text"
          autoComplete="off"
          {...autoDirection(text)}
          value={text}
          onChange={(event) => props.onChange(event.currentTarget.value)}
        />
        {optional ? (
          <FieldDescription>
            {t("app.workflow.setting.optional")}
          </FieldDescription>
        ) : null}
        {error ? <FieldError data-problem>{error}</FieldError> : null}
      </Field>
    );
  }
  if (field.kind === "number") {
    return (
      <Field name={field.name} invalid={error !== null}>
        <FieldLabel>{label}</FieldLabel>
        <Input
          type="text"
          inputMode="decimal"
          autoComplete="off"
          value={text}
          onChange={(event) =>
            props.onChange(latinDigits(event.currentTarget.value))
          }
        />
        {optional ? (
          <FieldDescription>
            {t("app.workflow.setting.optional")}
          </FieldDescription>
        ) : null}
        {error ? <FieldError data-problem>{error}</FieldError> : null}
      </Field>
    );
  }
  const described = error ? { "aria-describedby": `${id}-error` } : {};
  return (
    <div className="flex flex-col items-start gap-2">
      {field.kind === "text" ? (
        <>
          <label htmlFor={id} className="ps-4 text-sm font-medium">
            {label}
          </label>
          <Textarea
            id={id}
            {...autoDirection(text)}
            value={text}
            {...(error ? { "aria-invalid": true } : {})}
            {...described}
            onChange={(event) => props.onChange(event.currentTarget.value)}
          />
          {optional ? (
            <p className="ps-4 text-xs text-muted-foreground">
              {t("app.workflow.setting.optional")}
            </p>
          ) : null}
        </>
      ) : field.kind === "switch" ? (
        <div className="flex min-block-11 items-center gap-3 ps-4">
          <Switch
            aria-labelledby={id}
            {...described}
            checked={value === true}
            onCheckedChange={(on) => props.onChange(on)}
          />
          <span id={id} className="text-sm font-medium">
            {label}
          </span>
        </div>
      ) : field.kind === "choice" ? (
        <Choice
          label={label}
          value={text}
          {...(field.required
            ? { placeholder: t("app.workflow.choose") }
            : { none: t("app.workflow.setting.none") })}
          options={(field.options ?? []).map((option) => ({
            value: option,
            label: stepText(t, stepType, field.name, option),
          }))}
          invalid={error !== null}
          describedBy={error ? `${id}-error` : undefined}
          onChange={(next) => props.onChange(next === NONE ? undefined : next)}
        />
      ) : (
        <div className="flex flex-col gap-0.5 ps-4 text-sm">
          <span className="font-medium">{label}</span>
          <span className="text-muted-foreground">
            {t("app.workflow.setting.other")}
          </span>
        </div>
      )}
      {error ? (
        <p
          id={`${id}-error`}
          data-problem
          className="ps-4 text-xs font-medium text-destructive"
        >
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** The active teams to choose from, and the one chosen whatever its state. */
function teamOptions(
  t: TFunction,
  teams: WorkflowPageData["teams"],
  chosen: string | null,
): ChoiceOption[] {
  const options = offered(teams, chosen).map(({ id, name, archivedAt }) => ({
    value: id,
    label:
      archivedAt === null ? name : t("app.workflow.team.archived", { name }),
  }));
  return chosen === null || options.some(({ value }) => value === chosen)
    ? options
    : [...options, { value: chosen, label: t("app.workflow.team.gone") }];
}

/** The organization's members by name, and the person chosen. */
function personOptions(
  t: TFunction,
  people: WorkflowPageData["people"],
  chosen: string | null,
): ChoiceOption[] {
  const options = [...people]
    .map(([value, name]) => ({
      value,
      label: name.trim() || t("app.access.member"),
    }))
    .sort((a, b) => a.label.localeCompare(b.label));
  return chosen === null || people.has(chosen)
    ? options
    : [...options, { value: chosen, label: t("app.workflow.person.gone") }];
}

type Performer = DraftStep["performer"];

/** Another person for a programme, one row each, and the way to add one. */
function Exceptions(props: {
  performer: Performer;
  data: Pick<WorkflowPageData, "people" | "programmes">;
  problems: (part: StepPart) => readonly StepProblem[];
  onChange: (
    exceptions: Performer["exceptions"],
    changed: `exception:${string}`,
  ) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const section = useRef<HTMLElement>(null);
  const added = useRef<string | null>(null);
  const { exceptions } = props.performer;
  const { people, programmes } = props.data;
  const free = offered(programmes).filter(
    (one) => !exceptions.some(({ programmeId }) => programmeId === one.id),
  );
  return (
    <section
      ref={section}
      aria-labelledby={id}
      className="flex flex-col items-start gap-2"
    >
      <h3 id={id} className="text-sm font-medium">
        {t("app.workflow.exceptions")}
      </h3>
      {exceptions.length === 0 ? null : (
        <ul className="flex flex-col gap-2 self-stretch">
          {exceptions.map(({ programmeId, userId }, index) => {
            const programme =
              programmes.find((one) => one.id === programmeId)?.name ??
              t("app.workflow.programme.gone");
            const part = `exception:${programmeId}` as const;
            const problems = props.problems(part);
            return (
              <li
                key={programmeId}
                data-exception={programmeId}
                className="flex flex-col gap-2"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <bdi className="min-inline-0 text-sm break-words">
                    {programme}
                  </bdi>
                  <div className="flex min-inline-0 items-center">
                    <Choice
                      label={t("app.workflow.exceptions.person", { programme })}
                      shortLabel={t("app.workflow.person")}
                      value={userId ?? NONE}
                      placeholder={t("app.workflow.choose")}
                      options={personOptions(t, people, userId)}
                      invalid={problems.length > 0}
                      describedBy={
                        problems.length > 0 ? `${id}-${index}` : undefined
                      }
                      onChange={(next) =>
                        props.onChange(
                          exceptions.map((one) =>
                            one.programmeId === programmeId
                              ? { programmeId, userId: next }
                              : one,
                          ),
                          part,
                        )
                      }
                    />
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={t("app.workflow.exceptions.remove", {
                        programme,
                      })}
                      onClick={() => {
                        props.onChange(
                          exceptions.filter(
                            (one) => one.programmeId !== programmeId,
                          ),
                          part,
                        );
                        section.current
                          ?.querySelector<HTMLElement>("[data-add-exception]")
                          ?.focus();
                      }}
                    >
                      <XIcon aria-hidden="true" />
                    </Button>
                  </div>
                </div>
                <Problems id={`${id}-${index}`} problems={problems} />
              </li>
            );
          })}
        </ul>
      )}
      <DropdownMenu>
        <DropdownMenuTrigger
          disabled={
            free.length === 0 || exceptions.length >= WORKFLOW_EXCEPTIONS_MAX
          }
          render={<Button variant="secondary" data-add-exception />}
        >
          <PlusIcon aria-hidden="true" />
          {t("app.workflow.exceptions.add")}
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          className="max-block-96"
          // On to the person for the programme that was added.
          finalFocus={() => {
            const row = section.current?.querySelector<HTMLElement>(
              `[data-exception="${added.current}"] button`,
            );
            added.current = null;
            return row ?? true;
          }}
        >
          {free.map((programme) => (
            <DropdownMenuItem
              key={programme.id}
              onClick={() => {
                added.current = programme.id;
                props.onChange(
                  [...exceptions, { programmeId: programme.id, userId: null }],
                  `exception:${programme.id}`,
                );
              }}
            >
              <bdi className="truncate">{programme.name}</bdi>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </section>
  );
}

/** What was refused, and what is known before the server is asked. */
export function knownProblems(
  stepType: WorkflowStepTypeInfo | undefined,
  problems: readonly StepProblem[],
): readonly StepProblem[] {
  return stepType || problems.some(({ code }) => code === "type_unavailable")
    ? problems
    : [...problems, { part: "step", code: "type_unavailable" }];
}

const kindText = (t: TFunction, type: string, kind: PerformerKind) =>
  t(
    kind === "anyone" && type === CREATE
      ? "app.workflow.performer.anyone.create"
      : `app.workflow.performer.${kind}`,
  );

/** Who does a step, in a line: what is chosen so far. */
export function performerText(
  t: TFunction,
  { type, performer }: Pick<DraftStep, "type" | "performer">,
  data: Pick<WorkflowPageData, "teams" | "people">,
): string {
  const { kind, teamId, userId } = performer;
  if (kind === null) return t("app.workflow.setting.none");
  const labelOf = (options: ChoiceOption[], chosen: string) =>
    isolate(options.find(({ value }) => value === chosen)?.label ?? "");
  if (kind === "person" && userId !== null) {
    return labelOf(personOptions(t, data.people, userId), userId);
  }
  if ((kind === "team" || kind === "assigned") && teamId !== null) {
    return t(`app.items.workflow.performer.${kind}`, {
      team: labelOf(teamOptions(t, data.teams, teamId), teamId),
    });
  }
  return kindText(t, type, kind);
}

export function StepCard(props: {
  steps: readonly DraftStep[];
  /** Which of `steps` this is, from 0. */
  index: number;
  data: WorkflowPageData;
  /** Whether the definition is for one programme, so has no exceptions. */
  ofProgramme: boolean;
  problems: readonly StepProblem[];
  /** The step as it is now, and which of its parts changed. */
  onChange: (step: DraftStep, changed: (part: StepPart) => boolean) => void;
  onMove: (by: -1 | 1) => void;
  onRemove: () => void;
  /** Beside the canvas, where one step's is open at a time. */
  onClose?: () => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const { steps, index, data, onClose } = props;
  const step = steps[index];
  if (!step) return null;
  const { performer } = step;
  const number = index + 1;
  const stepType = data.stepTypes.find((one) => one.type === step.type);
  const byPerson = stepType?.performedBy === "person";
  const withExceptions =
    byPerson &&
    performer.kind === "person" &&
    (!props.ofProgramme || performer.exceptions.length > 0);

  // Each part says its own problems; the step says those with no part here.
  const shown = (part: StepPart) =>
    part === "performer"
      ? byPerson
      : part === "return"
        ? step.type === APPROVE
        : part.startsWith("setting:")
          ? stepType?.settings.some(({ name }) => part === `setting:${name}`)
          : part.startsWith("exception:") &&
            withExceptions &&
            performer.exceptions.some(
              ({ programmeId }) => part === `exception:${programmeId}`,
            );
  const problems = (part: StepPart) =>
    props.problems.filter((problem) => problem.part === part);
  const ofStep = knownProblems(stepType, props.problems).filter(
    ({ part }) => !shown(part),
  );

  const choose = (next: Partial<Performer>, changed: StepPart) =>
    props.onChange(
      { ...step, performer: { ...performer, ...next } },
      (part) => part === changed,
    );
  const performerProblems = problems("performer");
  const performerRefused = performerProblems.length > 0;
  // The part that is refused: what was chosen, or how.
  const howRefused = performerProblems.some(({ code }) =>
    code.startsWith("performer_"),
  );
  const performerError = performerRefused ? `${id}-performer` : undefined;
  const returnProblems = problems("return");
  const returnable = steps
    .map((one, at) => ({ one, at }))
    .filter(({ one, at }) => at < index || one.key === step.returnTo);
  const performerLabel = t(
    step.type === CREATE
      ? "app.workflow.performer.create"
      : "app.workflow.performer",
  );

  // The canvas runs in the reading direction, the list down the page.
  const [Before, After, before, after] = onClose
    ? ([ArrowLeftIcon, ArrowRightIcon, "earlier", "later"] as const)
    : ([ArrowUpIcon, ArrowDownIcon, "up", "down"] as const);
  const turned = onClose ? "rtl:-scale-x-100" : undefined;
  const Root = onClose ? "section" : "li";
  return (
    <Root
      {...(onClose ? {} : { "data-step": step.key })}
      data-step-form={step.key}
      aria-labelledby={`${id}-title`}
      onKeyDown={(event) => {
        // A menu of the form is outside of it, and closes itself.
        if (
          event.key === "Escape" &&
          event.currentTarget.contains(event.target as Node)
        ) {
          onClose?.();
        }
      }}
    >
      <Card>
        <CardHeader>
          <div className="flex min-inline-0 flex-col gap-1">
            <CardTitle
              id={`${id}-title`}
              tabIndex={-1}
              data-step-title
              className="min-inline-0 rounded-lg break-words"
              {...(ofStep.length > 0
                ? { "aria-describedby": `${id}-step` }
                : {})}
            >
              {t("app.workflow.step.numbered", {
                number,
                name: stepName(t, data.stepTypes, step),
              })}
            </CardTitle>
            {step.name.trim() === "" ? null : (
              <CardDescription data-step-type>
                {typeName(t, data.stepTypes, step.type)}
              </CardDescription>
            )}
          </div>
          <div className="flex items-center">
            {index === 0 ? null : (
              <>
                <Button
                  variant="ghost"
                  size="icon"
                  data-move="up"
                  disabled={index === 1}
                  aria-label={t(`app.workflow.step.${before}`, { number })}
                  onClick={() => props.onMove(-1)}
                >
                  <Before aria-hidden="true" className={turned} />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  data-move="down"
                  disabled={index === steps.length - 1}
                  aria-label={t(`app.workflow.step.${after}`, { number })}
                  onClick={() => props.onMove(1)}
                >
                  <After aria-hidden="true" className={turned} />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  data-remove
                  aria-label={t("app.workflow.step.remove", { number })}
                  onClick={props.onRemove}
                >
                  <Trash2Icon aria-hidden="true" />
                </Button>
              </>
            )}
            {onClose ? (
              <Button
                variant="ghost"
                size="icon"
                data-close
                aria-label={t("app.workflow.step.close")}
                onClick={onClose}
              >
                <XIcon aria-hidden="true" />
              </Button>
            ) : null}
          </div>
        </CardHeader>
        <Problems id={`${id}-step`} problems={ofStep} />
        <Field name="name">
          <FieldLabel>{t("app.workflow.step.name")}</FieldLabel>
          <Input
            type="text"
            autoComplete="off"
            data-step-name
            maxLength={WORKFLOW_STEP_NAME_MAX}
            {...autoDirection(step.name)}
            value={step.name}
            onChange={(event) =>
              props.onChange(
                { ...step, name: event.currentTarget.value },
                () => false,
              )
            }
          />
          <FieldDescription>
            {t("app.workflow.step.name.hint", {
              type: typeName(t, data.stepTypes, step.type),
            })}
          </FieldDescription>
        </Field>
        {stepType?.settings.map((field) => (
          <SettingControl
            key={field.name}
            field={field}
            stepType={stepType}
            value={step.settings[field.name]}
            problem={problems(`setting:${field.name}`)[0]}
            onChange={(value) =>
              props.onChange(
                {
                  ...step,
                  settings: { ...step.settings, [field.name]: value },
                },
                (part) => part === `setting:${field.name}`,
              )
            }
          />
        ))}
        {stepType?.performedBy === "system" ? (
          <p className="text-sm text-muted-foreground">
            {t("app.workflow.step.system")}
          </p>
        ) : null}
        {byPerson ? (
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <Choice
                label={performerLabel}
                value={performer.kind ?? NONE}
                placeholder={t("app.workflow.choose")}
                options={performerKinds(step.type).map((kind) => ({
                  value: kind,
                  label: kindText(t, step.type, kind),
                }))}
                invalid={howRefused}
                describedBy={performerError}
                hook="performer"
                onChange={(kind) =>
                  // The exceptions may go with it, and what was wrong there.
                  props.onChange(
                    {
                      ...step,
                      performer: { ...performer, kind: kind as PerformerKind },
                    },
                    (part) =>
                      part === "performer" || part.startsWith("exception:"),
                  )
                }
              />
              {performer.kind === "team" || performer.kind === "assigned" ? (
                <Choice
                  label={t("app.workflow.team")}
                  value={performer.teamId ?? NONE}
                  placeholder={t("app.workflow.choose")}
                  options={teamOptions(t, data.teams, performer.teamId)}
                  invalid={performerRefused && !howRefused}
                  describedBy={performerError}
                  hook="team"
                  onChange={(teamId) => choose({ teamId }, "performer")}
                />
              ) : null}
              {performer.kind === "person" ? (
                <Choice
                  label={t("app.workflow.person")}
                  value={performer.userId ?? NONE}
                  placeholder={t("app.workflow.choose")}
                  options={personOptions(t, data.people, performer.userId)}
                  invalid={performerRefused && !howRefused}
                  describedBy={performerError}
                  hook="person"
                  onChange={(userId) => choose({ userId }, "performer")}
                />
              ) : null}
            </div>
            <Problems id={`${id}-performer`} problems={performerProblems} />
          </div>
        ) : null}
        {withExceptions ? (
          <Exceptions
            performer={performer}
            data={data}
            problems={problems}
            onChange={(exceptions, changed) => choose({ exceptions }, changed)}
          />
        ) : null}
        {step.type === APPROVE ? (
          <div className="flex flex-col items-start gap-2">
            <Choice
              label={t("app.workflow.return")}
              value={step.returnTo ?? NONE}
              placeholder={t("app.workflow.choose")}
              options={returnable.map(({ one, at }) => ({
                value: one.key,
                label: t("app.workflow.step.numbered", {
                  number: at + 1,
                  name: stepName(t, data.stepTypes, one),
                }),
              }))}
              invalid={returnProblems.length > 0}
              describedBy={
                returnProblems.length > 0 ? `${id}-return` : undefined
              }
              hook="return"
              onChange={(returnTo) =>
                props.onChange(
                  { ...step, returnTo },
                  (part) => part === "return",
                )
              }
            />
            <p className="text-xs text-muted-foreground">
              {t("app.workflow.return.hint")}
            </p>
            <Problems id={`${id}-return`} problems={returnProblems} />
          </div>
        ) : null}
      </Card>
    </Root>
  );
}
