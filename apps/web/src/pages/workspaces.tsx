// Settings → Workspaces (#105), for owners and admins: the workspaces with
// their numbers; create, rename, archive and restore. Workspace 0 has no
// archive action. A workspace's row opens its members and history.
import { workspaceRoutes } from "@mediaapp/shared";
import {
  Badge,
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  FieldGroup,
  Item,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
  PageHeader,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  useSmallScreen,
} from "@mediaapp/ui";
import { useForm } from "@tanstack/react-form";
import {
  type ErrorComponentProps,
  Link,
  getRouteApi,
  useRouter,
} from "@tanstack/react-router";
import { EllipsisIcon, PlusIcon } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { checkForm, errorMessage } from "../explain.ts";
import {
  type Workspace,
  archivable,
  createWorkspace,
  leftOpenAlone,
  onlyOneOpen,
  updateWorkspace,
  workspaceName,
} from "../workspace-admin.ts";
import { Failure } from "./entry.tsx";
import { SettingsHeader } from "./settings-nav.tsx";
import { Failed, Loading } from "./states.tsx";
import { TextField, focusFirstRefused } from "./text-field.tsx";

const route = getRouteApi("/settings/workspaces");

function Header(props: { children?: ReactNode }) {
  const { t } = useTranslation();
  return (
    <SettingsHeader
      actions={props.children}
      header={(actions) => (
        <PageHeader
          title={t("app.workspaces.title")}
          description={t("app.workspaces.description")}
        >
          {actions}
        </PageHeader>
      )}
    />
  );
}

/** A workspace's number, as a round chip in front of its name. */
export function WorkspaceNumber(props: { number: number }) {
  const { t } = useTranslation();
  return (
    <span
      className="flex block-10 min-inline-10 shrink-0 items-center justify-center rounded-full bg-well px-2 text-sm font-semibold tabular-nums inset-shadow-rim"
      aria-label={t("app.workspaces.number", { number: props.number })}
      role="img"
    >
      {props.number}
    </span>
  );
}

/** The name form, for a new workspace or a new name. */
function NameForm(props: {
  title: string;
  description: string;
  submit: string;
  initial: string;
  onSave: (name: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [failure, setFailure] = useState<unknown>(null);
  const element = useRef<HTMLFormElement>(null);
  const form = useForm({
    defaultValues: { name: props.initial },
    validators: {
      onSubmit: ({ value }) =>
        checkForm(workspaceRoutes.createWorkspace.schema.body, value),
    },
    onSubmitInvalid: ({ formApi }) =>
      focusFirstRefused(element.current, formApi, ["name"]),
    onSubmit: async ({ value }) => {
      setFailure(null);
      try {
        await props.onSave(value.name.trim());
      } catch (error) {
        setFailure(error);
      }
    },
  });
  return (
    <form
      ref={element}
      noValidate
      className="flex flex-col gap-6"
      onSubmit={(event) => {
        event.preventDefault();
        void form.handleSubmit();
      }}
    >
      <DialogHeader>
        <DialogTitle>{props.title}</DialogTitle>
        <DialogDescription>{props.description}</DialogDescription>
      </DialogHeader>
      {failure ? <Failure>{errorMessage(t, failure)}</Failure> : null}
      <FieldGroup>
        <form.Field name="name">
          {(field) => (
            <TextField
              field={field}
              label={t("app.workspaces.name")}
              autoComplete="off"
              autoFocus
            />
          )}
        </form.Field>
      </FieldGroup>
      <form.Subscribe selector={(state) => state.isSubmitting}>
        {(submitting) => (
          <DialogFooter>
            <DialogClose
              disabled={submitting}
              render={<Button type="button" variant="secondary" />}
            >
              {t("app.members.cancel")}
            </DialogClose>
            <Button type="submit" disabled={submitting} aria-busy={submitting}>
              {props.submit}
            </Button>
          </DialogFooter>
        )}
      </form.Subscribe>
    </form>
  );
}

/** What a row can do: open, rename, and archive or restore. */
interface RowActions {
  busy: boolean;
  onRename: (workspace: Workspace, from: HTMLElement | null) => void;
  onArchive: (workspace: Workspace, from: HTMLElement | null) => void;
  onRestore: (workspace: Workspace, from: HTMLElement | null) => void;
}

/** "Archived", or for workspace 0 that it is the main one. */
function Status(props: { workspace: Workspace }) {
  const { t } = useTranslation();
  if (props.workspace.archived) {
    return <Badge>{t("app.workspaces.archived")}</Badge>;
  }
  return props.workspace.number === 0 ? (
    <span className="text-sm text-muted-foreground">
      {t("app.workspaces.main")}
    </span>
  ) : null;
}

function WorkspaceRow(props: RowActions & { workspace: Workspace }) {
  const { t } = useTranslation();
  const { workspace, busy } = props;
  const name = workspaceName(t, workspace);
  return (
    <TableRow>
      <TableCell className="inline-16">
        <WorkspaceNumber number={workspace.number} />
      </TableCell>
      <TableCell>
        <Link
          to="/settings/workspaces/$number"
          params={{ number: String(workspace.number) }}
          className="font-medium underline-offset-4 hover:underline"
        >
          <bdi>{name}</bdi>
        </Link>
      </TableCell>
      <TableCell>
        <Status workspace={workspace} />
      </TableCell>
      <TableCell className="text-end">
        <div className="flex justify-end gap-1">
          <Button
            variant="ghost"
            disabled={busy}
            aria-label={t("app.workspaces.rename.label", { name })}
            onClick={(event) => props.onRename(workspace, event.currentTarget)}
          >
            {t("app.workspaces.rename")}
          </Button>
          {archivable(workspace) ? (
            workspace.archived ? (
              <Button
                variant="ghost"
                disabled={busy}
                aria-label={t("app.workspaces.restore.label", { name })}
                onClick={(event) =>
                  props.onRestore(workspace, event.currentTarget)
                }
              >
                {t("app.workspaces.restore")}
              </Button>
            ) : (
              <Button
                variant="ghost"
                disabled={busy}
                aria-label={t("app.workspaces.archive.label", { name })}
                onClick={(event) =>
                  props.onArchive(workspace, event.currentTarget)
                }
              >
                {t("app.workspaces.archive")}
              </Button>
            )
          ) : null}
        </div>
      </TableCell>
    </TableRow>
  );
}

/** A workspace as a row of the list that stands for the table below 1024px. */
function WorkspaceItem(props: RowActions & { workspace: Workspace }) {
  const { t } = useTranslation();
  const menu = useRef<HTMLButtonElement>(null);
  // What was chosen waits until the menu has gone: a sheet never opens on
  // top of another.
  const chosen = useRef<(() => void) | null>(null);
  const { workspace, busy } = props;
  const name = workspaceName(t, workspace);
  const actions = t("app.workspaces.actions.for", { name });
  return (
    <Item role="listitem">
      <WorkspaceNumber number={workspace.number} />
      <ItemContent>
        <ItemTitle className="flex">
          <Link
            to="/settings/workspaces/$number"
            params={{ number: String(workspace.number) }}
            className="flex min-inline-0"
          >
            <bdi className="min-inline-0 truncate rtl:text-end">{name}</bdi>
          </Link>
        </ItemTitle>
        <ItemDescription>
          {workspace.archived
            ? t("app.workspaces.archived")
            : workspace.number === 0
              ? t("app.workspaces.main")
              : t("app.workspaces.open")}
        </ItemDescription>
      </ItemContent>
      <DropdownMenu
        onOpenChangeComplete={(open) => {
          const next = chosen.current;
          chosen.current = null;
          if (!open) next?.();
        }}
      >
        <DropdownMenuTrigger
          render={
            <Button
              ref={menu}
              variant="ghost"
              size="icon"
              disabled={busy}
              aria-label={actions}
              className="-me-2"
            />
          }
        >
          <EllipsisIcon aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuContent aria-label={actions}>
          <DropdownMenuItem
            render={
              <Link
                to="/settings/workspaces/$number"
                params={{ number: String(workspace.number) }}
              />
            }
          >
            {t("app.workspaces.open_members")}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            onClick={() => {
              chosen.current = () => props.onRename(workspace, menu.current);
            }}
          >
            {t("app.workspaces.rename")}
          </DropdownMenuItem>
          {archivable(workspace) ? (
            <DropdownMenuItem
              onClick={() => {
                chosen.current = () =>
                  workspace.archived
                    ? props.onRestore(workspace, menu.current)
                    : props.onArchive(workspace, menu.current);
              }}
            >
              {t(
                workspace.archived
                  ? "app.workspaces.restore"
                  : "app.workspaces.archive",
              )}
            </DropdownMenuItem>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
    </Item>
  );
}

/** What the archive dialog says before `workspace` is archived. */
export function ArchiveDescription(props: {
  workspaces: readonly Workspace[];
  workspace: Workspace;
}) {
  const { t } = useTranslation();
  const left = leftOpenAlone(props.workspaces, props.workspace);
  return (
    <DialogDescription>
      {t("app.workspaces.archive.description")}
      {left ? (
        <span className="mbs-2 block">
          {t("app.workspaces.archive.last", { name: workspaceName(t, left) })}
        </span>
      ) : null}
    </DialogDescription>
  );
}

/** What a dialog is open for. */
type Asking =
  | { kind: "create" }
  | { kind: "rename"; workspace: Workspace }
  | { kind: "archive"; workspace: Workspace };

/**
 * The workspaces in a table, or below 1024px a list. Each handler rejects
 * with what the server answered; the page shows the refusal.
 */
export function WorkspaceList(props: {
  workspaces: readonly Workspace[];
  onCreate: (name: string) => Promise<void>;
  onRename: (number: number, name: string) => Promise<void>;
  onArchive: (number: number, archived: boolean) => Promise<void>;
}) {
  const { t } = useTranslation();
  const small = useSmallScreen();
  const [failure, setFailure] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState<Asking | null>(null);
  // Kept while the dialog closes, so its words do not vanish first; counted,
  // so that each opening starts with an empty form.
  const [asked, setAsked] = useState<{ asking: Asking; turn: number } | null>(
    null,
  );
  const opener = useRef<HTMLElement | null>(null);
  const ask = (next: Asking, from: HTMLElement | null) => {
    opener.current = from;
    setFailure(null);
    setAsked((last) => ({ asking: next, turn: (last?.turn ?? 0) + 1 }));
    setAsking(next);
  };
  const run = (step: () => Promise<void>) => {
    setFailure(null);
    setBusy(true);
    step()
      .catch((error: unknown) => setFailure(error))
      .finally(() => setBusy(false));
  };
  const actions: RowActions = {
    busy,
    onRename: (workspace, from) => ask({ kind: "rename", workspace }, from),
    onArchive: (workspace, from) => ask({ kind: "archive", workspace }, from),
    onRestore: (workspace) =>
      run(() => props.onArchive(workspace.number, false)),
  };
  const only = onlyOneOpen(props.workspaces);
  const shown = asked?.asking;
  const shownName =
    shown && shown.kind !== "create" ? workspaceName(t, shown.workspace) : "";
  return (
    <>
      <Header>
        <Button
          onClick={(event) => ask({ kind: "create" }, event.currentTarget)}
        >
          <PlusIcon aria-hidden="true" />
          {t("app.workspaces.create")}
        </Button>
      </Header>
      {only ? (
        <div className="flex flex-col gap-1 text-sm text-muted-foreground">
          <p>{t("app.workspaces.purpose")}</p>
          <p>{t("app.workspaces.only")}</p>
        </div>
      ) : null}
      {failure ? <Failure>{errorMessage(t, failure)}</Failure> : null}
      {small ? (
        <ItemGroup
          role="list"
          aria-label={t("app.workspaces.title")}
          aria-busy={busy}
        >
          {props.workspaces.map((workspace) => (
            <WorkspaceItem
              key={workspace.number}
              workspace={workspace}
              {...actions}
            />
          ))}
        </ItemGroup>
      ) : (
        <Table aria-label={t("app.workspaces.title")} aria-busy={busy}>
          <TableHeader>
            <TableRow>
              <TableHead scope="col">
                {t("app.workspaces.number.head")}
              </TableHead>
              <TableHead scope="col">{t("app.workspaces.name")}</TableHead>
              <TableHead scope="col">{t("app.workspaces.status")}</TableHead>
              <TableHead scope="col">
                <span className="sr-only">{t("app.members.actions")}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {props.workspaces.map((workspace) => (
              <WorkspaceRow
                key={workspace.number}
                workspace={workspace}
                {...actions}
              />
            ))}
          </TableBody>
        </Table>
      )}
      <Dialog
        open={asking !== null}
        onOpenChange={(open) => {
          if (!open) setAsking(null);
        }}
      >
        <DialogContent finalFocus={opener}>
          {shown?.kind === "archive" ? (
            <>
              <DialogHeader>
                <DialogTitle>
                  {t("app.workspaces.archive.title", { name: shownName })}
                </DialogTitle>
                <ArchiveDescription
                  workspaces={props.workspaces}
                  workspace={shown.workspace}
                />
              </DialogHeader>
              <DialogFooter>
                <DialogClose render={<Button variant="secondary" />}>
                  {t("app.members.cancel")}
                </DialogClose>
                <Button
                  variant="destructive"
                  onClick={() => {
                    setAsking(null);
                    run(() => props.onArchive(shown.workspace.number, true));
                  }}
                >
                  {t("app.workspaces.archive")}
                </Button>
              </DialogFooter>
            </>
          ) : shown ? (
            <NameForm
              key={asked.turn}
              title={
                shown.kind === "create"
                  ? t("app.workspaces.create.title")
                  : t("app.workspaces.rename.title", { name: shownName })
              }
              description={t(
                shown.kind === "create"
                  ? "app.workspaces.create.description"
                  : "app.workspaces.rename.description",
              )}
              submit={t(
                shown.kind === "create"
                  ? "app.workspaces.create"
                  : "app.workspaces.rename.save",
              )}
              // A starting name is not prefilled: saved as it is shown, it
              // would stay in one language for everyone.
              initial={
                shown.kind === "create" ? "" : (shown.workspace.name ?? "")
              }
              onSave={async (name) => {
                if (shown.kind === "create") await props.onCreate(name);
                else await props.onRename(shown.workspace.number, name);
                setAsking(null);
              }}
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
}

/** The workspaces page: the list, with its changes sent to the server. */
export function WorkspacesPage() {
  const workspaces = route.useLoaderData();
  const { api } = route.useRouteContext();
  const router = useRouter();
  if (!api) return null;
  return (
    <WorkspaceList
      workspaces={workspaces}
      onCreate={async (name) => {
        await createWorkspace(api, name);
        await router.invalidate();
      }}
      onRename={async (number, name) => {
        await updateWorkspace(api, number, { name });
        await router.invalidate();
      }}
      onArchive={async (number, archived) => {
        try {
          await updateWorkspace(api, number, { archived });
        } finally {
          // Someone else may have changed the list in the meantime.
          await router.invalidate();
        }
      }}
    />
  );
}

export function WorkspacesLoading() {
  return (
    <>
      <Header />
      <Loading />
    </>
  );
}

export function WorkspacesFailed({ error }: ErrorComponentProps) {
  return (
    <>
      <Header />
      <Failed error={error} />
    </>
  );
}
