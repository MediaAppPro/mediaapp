// Settings → Roles (#105, PR 11), for owners and admins: the workspace
// roles, each with how many people hold it, and the permissions each holds.
// From 768px wide the permissions are a grid, grouped by module with core's
// first, one column per role; below it one role is chosen and its
// permissions are a list of switches. A new role starts as a copy.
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
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
  FieldGroup,
  Item,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
  PageHeader,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  useLocale,
  useSmallScreen,
} from "@mediaapp/ui";
import { useForm } from "@tanstack/react-form";
import {
  type ErrorComponentProps,
  getRouteApi,
  useRouter,
} from "@tanstack/react-router";
import { ChevronDownIcon, EllipsisIcon, PlusIcon } from "lucide-react";
import {
  type ReactNode,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useTranslation } from "react-i18next";
import { checkForm, errorMessage } from "../explain.ts";
import { describeModule } from "../module-admin.ts";
import {
  CORE_GROUP,
  type DeclaredPermission,
  type PermissionGroup,
  type WorkspaceRole,
  archiveBlock,
  confirmsRevoke,
  createRole,
  permissionGroups,
  permissionLabel,
  setPermission,
  updateRole,
} from "../role-admin.ts";
import { type Workspace, roleName, workspaceName } from "../workspace-admin.ts";
import { Failure } from "./entry.tsx";
import { SettingsHeader } from "./settings-nav.tsx";
import { Failed, Loading } from "./states.tsx";
import { TextField, focusFirstRefused } from "./text-field.tsx";

const route = getRouteApi("/settings/roles");

/** Below this width one role's permissions are shown at a time. */
const NARROW = "(width < 48rem)";

function subscribeNarrow(onChange: () => void): () => void {
  if (typeof window === "undefined" || !window.matchMedia) return () => {};
  const query = window.matchMedia(NARROW);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

const isNarrow = () =>
  typeof window !== "undefined" &&
  !!window.matchMedia &&
  window.matchMedia(NARROW).matches;

function useNarrow(): boolean {
  return useSyncExternalStore(subscribeNarrow, isNarrow, () => false);
}

function Header(props: { children?: ReactNode }) {
  const { t } = useTranslation();
  return (
    <SettingsHeader
      actions={props.children}
      header={(actions) => (
        <PageHeader
          title={t("app.roles.title")}
          description={t("app.roles.description")}
        >
          {actions}
        </PageHeader>
      )}
    />
  );
}

/** A group's heading: "General" for core, otherwise the module's name. */
function groupName(t: ReturnType<typeof useTranslation>["t"], id: string) {
  return id === CORE_GROUP ? t("app.roles.core") : describeModule(t, id).name;
}

/** "3 people hold this role", or that no one does. */
function Holders(props: { role: WorkspaceRole }) {
  const { t } = useTranslation();
  return <>{t("app.roles.holders", { count: props.role.holders })}</>;
}

/** Why a role cannot be archived, when it cannot. */
function blockReason(
  t: ReturnType<typeof useTranslation>["t"],
  role: WorkspaceRole,
): string | null {
  const block = archiveBlock(role);
  if (block === "contributor") return t("app.roles.archive.contributor");
  if (block === "held") return t("app.roles.archive.held");
  if (block === "teams") return t("app.roles.archive.teams");
  return null;
}

/**
 * The teams that hold a role, and where (#103, decision 12): "Night desk in
 * Studio", archived teams and workspaces marked so. Nothing when none do.
 */
function TeamHolders(props: {
  role: WorkspaceRole;
  workspaces: readonly Workspace[];
}) {
  const { t } = useTranslation();
  const locale = useLocale();
  if (props.role.archived || props.role.teamHolders.length === 0) return null;
  const isolate = (name: string) => `\u2068${name}\u2069`;
  const holdings = props.role.teamHolders.map((holding) => {
    const workspace = props.workspaces.find(
      (one) => one.number === holding.workspaceNumber,
    );
    const team = holding.teamArchived
      ? t("app.roles.teams.archived", { team: isolate(holding.team) })
      : isolate(holding.team);
    const where = isolate(
      workspace
        ? workspaceName(t, workspace)
        : t("app.workspaces.number", { number: holding.workspaceNumber }),
    );
    return holding.workspaceArchived
      ? t("app.roles.teams.in_archived", { team, workspace: where })
      : t("app.roles.teams.in", { team, workspace: where });
  });
  return (
    <span className="block text-xs text-muted-foreground">
      {t("app.roles.teams", {
        teams: new Intl.ListFormat(locale, { type: "conjunction" }).format(
          holdings,
        ),
      })}
    </span>
  );
}

/** What a role's row can do. */
interface RowActions {
  busy: boolean;
  /** Every workspace, to name those where teams hold a role. */
  workspaces: readonly Workspace[];
  onRename: (role: WorkspaceRole, from: HTMLElement | null) => void;
  onArchive: (role: WorkspaceRole, from: HTMLElement | null) => void;
  onRestore: (role: WorkspaceRole) => void;
}

function RoleRow(props: RowActions & { role: WorkspaceRole }) {
  const { t } = useTranslation();
  const { role, busy } = props;
  const name = roleName(t, role);
  const reason = blockReason(t, role);
  const reasonId = useId();
  return (
    <TableRow>
      <TableCell className="font-medium">
        <bdi>{name}</bdi>
      </TableCell>
      <TableCell className="text-muted-foreground">
        <Holders role={role} />
      </TableCell>
      <TableCell>
        {role.archived ? (
          <Badge>{t("app.roles.archived")}</Badge>
        ) : reason ? (
          <span id={reasonId} className="text-sm text-muted-foreground">
            {reason}
            <TeamHolders role={role} workspaces={props.workspaces} />
          </span>
        ) : (
          <TeamHolders role={role} workspaces={props.workspaces} />
        )}
      </TableCell>
      <TableCell className="text-end">
        <div className="flex justify-end gap-1">
          <Button
            variant="ghost"
            disabled={busy}
            aria-label={t("app.roles.rename.label", { name })}
            onClick={(event) => props.onRename(role, event.currentTarget)}
          >
            {t("app.roles.rename")}
          </Button>
          {role.archived ? (
            <Button
              variant="ghost"
              disabled={busy}
              aria-label={t("app.roles.restore.label", { name })}
              onClick={() => props.onRestore(role)}
            >
              {t("app.roles.restore")}
            </Button>
          ) : (
            <Button
              variant="ghost"
              disabled={busy || reason !== null}
              aria-label={t("app.roles.archive.label", { name })}
              {...(reason ? { "aria-describedby": reasonId } : {})}
              onClick={(event) => props.onArchive(role, event.currentTarget)}
            >
              {t("app.roles.archive")}
            </Button>
          )}
        </div>
      </TableCell>
    </TableRow>
  );
}

/** A role as a row of the list that stands for the table below 1024px. */
function RoleItem(props: RowActions & { role: WorkspaceRole }) {
  const { t } = useTranslation();
  const menu = useRef<HTMLButtonElement>(null);
  // What was chosen waits until the menu has gone: a sheet never opens on
  // top of another.
  const chosen = useRef<(() => void) | null>(null);
  const { role, busy } = props;
  const name = roleName(t, role);
  const reason = blockReason(t, role);
  const actions = t("app.roles.actions.for", { name });
  return (
    <Item role="listitem">
      <ItemContent>
        <ItemTitle className="flex">
          <bdi className="min-inline-0 truncate rtl:text-end">{name}</bdi>
        </ItemTitle>
        <ItemDescription>
          {role.archived ? t("app.roles.archived") : <Holders role={role} />}
        </ItemDescription>
        {reason ? (
          <ItemDescription className="line-clamp-none text-xs">
            {reason}
          </ItemDescription>
        ) : null}
        <TeamHolders role={role} workspaces={props.workspaces} />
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
            onClick={() => {
              chosen.current = () => props.onRename(role, menu.current);
            }}
          >
            {t("app.roles.rename")}
          </DropdownMenuItem>
          {role.archived ? (
            <DropdownMenuItem onClick={() => props.onRestore(role)}>
              {t("app.roles.restore")}
            </DropdownMenuItem>
          ) : (
            <DropdownMenuItem
              disabled={reason !== null}
              onClick={() => {
                chosen.current = () => props.onArchive(role, menu.current);
              }}
            >
              {t("app.roles.archive")}
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </Item>
  );
}

/** One role chosen from a list, as a pill that opens it. */
function RolePicker(props: {
  label: string;
  roles: readonly WorkspaceRole[];
  value: string;
  onChange: (roleId: string) => void;
}) {
  const { t } = useTranslation();
  const current = props.roles.find((role) => role.id === props.value);
  const shown = roleName(t, current);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            type="button"
            variant="secondary"
            aria-label={`${props.label}: ${shown}`}
            className="max-inline-full self-start"
          />
        }
      >
        <span className="text-muted-foreground">{props.label}</span>
        <bdi className="min-inline-0 truncate">{shown}</bdi>
        <ChevronDownIcon aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-block-96">
        <DropdownMenuGroup>
          <DropdownMenuLabel>{props.label}</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={props.value}
            onValueChange={(value) => props.onChange(value as string)}
          >
            {props.roles.map((role) => (
              <DropdownMenuRadioItem key={role.id} value={role.id} closeOnClick>
                <bdi className="truncate">{roleName(t, role)}</bdi>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * The switch a change came from, for the dialog to give focus back to. The
 * change event is the hidden checkbox's, which sits after the switch, and
 * React reads it at the root, so its `currentTarget` is not the switch.
 */
function switchOf(event: Event): HTMLElement | null {
  const target = event.target;
  if (target instanceof HTMLElement) {
    const own = target.closest<HTMLElement>('[role="switch"]');
    if (own) return own;
    let before = target.previousElementSibling;
    while (before && before.getAttribute("role") !== "switch") {
      before = before.previousElementSibling;
    }
    if (before instanceof HTMLElement) return before;
  }
  return null;
}

/** A switch for one permission of one role. */
type Toggle = (
  role: WorkspaceRole,
  permission: DeclaredPermission,
  held: boolean,
  from: HTMLElement | null,
) => void;

/** From 768px: permissions as rows, grouped by module; roles as columns. */
function PermissionGrid(props: {
  groups: readonly PermissionGroup[];
  roles: readonly WorkspaceRole[];
  busy: boolean;
  onToggle: Toggle;
}) {
  const { t } = useTranslation();
  return (
    <Table aria-label={t("app.roles.permissions")} aria-busy={props.busy}>
      <TableHeader>
        <TableRow>
          <TableHead scope="col">{t("app.roles.permission")}</TableHead>
          {props.roles.map((role) => (
            <TableHead key={role.id} scope="col" className="text-center">
              <bdi className="line-clamp-2 max-inline-40 whitespace-normal">
                {roleName(t, role)}
              </bdi>
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      {props.groups.map((group) => (
        <TableBody key={group.moduleId}>
          <TableRow>
            <TableHead
              scope="colgroup"
              colSpan={props.roles.length + 1}
              className="pbs-6 text-start font-semibold text-foreground"
            >
              {groupName(t, group.moduleId)}
            </TableHead>
          </TableRow>
          {group.keys.map((key) => {
            const permission = { key, moduleId: group.moduleId };
            const label = permissionLabel(t, permission);
            return (
              <TableRow key={key}>
                <TableHead scope="row" className="font-normal">
                  {label}
                </TableHead>
                {props.roles.map((role) => {
                  const held = role.permissions.includes(key);
                  return (
                    <TableCell key={role.id} className="text-center">
                      <Switch
                        checked={held}
                        disabled={props.busy}
                        aria-label={t("app.roles.switch", {
                          permission: label,
                          role: roleName(t, role),
                        })}
                        onCheckedChange={(next, details) =>
                          props.onToggle(
                            role,
                            permission,
                            next,
                            switchOf(details.event),
                          )
                        }
                      />
                    </TableCell>
                  );
                })}
              </TableRow>
            );
          })}
        </TableBody>
      ))}
    </Table>
  );
}

/** Below 768px: one role chosen, its permissions as switches by module. */
function PermissionForm(props: {
  groups: readonly PermissionGroup[];
  roles: readonly WorkspaceRole[];
  busy: boolean;
  onToggle: Toggle;
}) {
  const { t } = useTranslation();
  const [chosen, setChosen] = useState(props.roles[0]?.id ?? "");
  const role =
    props.roles.find((one) => one.id === chosen) ?? props.roles[0] ?? null;
  if (!role) return null;
  return (
    <div className="flex flex-col gap-4" aria-busy={props.busy}>
      <RolePicker
        label={t("app.roles.role")}
        roles={props.roles}
        value={role.id}
        onChange={setChosen}
      />
      <p className="text-sm text-muted-foreground">
        <Holders role={role} />
      </p>
      {props.groups.map((group) => (
        <section key={group.moduleId} className="flex flex-col">
          <h3 className="pbe-1 text-sm font-semibold">
            {groupName(t, group.moduleId)}
          </h3>
          <ul className="flex flex-col">
            {group.keys.map((key) => {
              const permission = { key, moduleId: group.moduleId };
              const label = permissionLabel(t, permission);
              const held = role.permissions.includes(key);
              return (
                <li
                  key={key}
                  className="flex min-block-11 items-center gap-3 border-be py-2 last:border-be-0"
                >
                  <span className="min-inline-0 flex-1 text-sm">{label}</span>
                  <Switch
                    checked={held}
                    disabled={props.busy}
                    aria-label={t("app.roles.switch", {
                      permission: label,
                      role: roleName(t, role),
                    })}
                    onCheckedChange={(next, details) =>
                      props.onToggle(
                        role,
                        permission,
                        next,
                        switchOf(details.event),
                      )
                    }
                  />
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}

/** The name form, for a new role (with the role it copies) or a new name. */
function RoleForm(props: {
  title: string;
  description: string;
  submit: string;
  initial: string;
  /** The roles a new one may copy; absent when renaming. */
  copyable?: readonly WorkspaceRole[];
  onSave: (name: string, copyFrom: string | undefined) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [failure, setFailure] = useState<unknown>(null);
  const element = useRef<HTMLFormElement>(null);
  const copyable = props.copyable ?? [];
  const [copyFrom, setCopyFrom] = useState(
    (copyable.find((role) => role.key === "contributor") ?? copyable[0])?.id ??
      "",
  );
  const form = useForm({
    defaultValues: { name: props.initial },
    validators: {
      onSubmit: ({ value }) =>
        checkForm(workspaceRoutes.createWorkspaceRole.schema.body, value),
    },
    onSubmitInvalid: ({ formApi }) =>
      focusFirstRefused(element.current, formApi, ["name"]),
    onSubmit: async ({ value }) => {
      setFailure(null);
      try {
        await props.onSave(
          value.name.trim(),
          props.copyable && copyFrom ? copyFrom : undefined,
        );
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
              label={t("app.roles.name")}
              autoComplete="off"
              autoFocus
            />
          )}
        </form.Field>
      </FieldGroup>
      {props.copyable && copyable.length > 0 ? (
        <RolePicker
          label={t("app.roles.copy_from")}
          roles={copyable}
          value={copyFrom}
          onChange={setCopyFrom}
        />
      ) : null}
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

/** What a dialog is open for. */
type Asking =
  | { kind: "create" }
  | { kind: "rename"; role: WorkspaceRole }
  | { kind: "archive"; role: WorkspaceRole }
  | { kind: "revoke"; role: WorkspaceRole; permission: DeclaredPermission };

/** The roles page's content. Each handler rejects with the server's answer. */
export function RoleList(props: {
  roles: readonly WorkspaceRole[];
  permissions: readonly DeclaredPermission[];
  enabled: ReadonlySet<string>;
  /** Every workspace, to name those where teams hold a role. */
  workspaces?: readonly Workspace[];
  onCreate: (name: string, copyFrom: string | undefined) => Promise<void>;
  onRename: (roleId: string, name: string) => Promise<void>;
  onArchive: (roleId: string, archived: boolean) => Promise<void>;
  onPermission: (
    roleId: string,
    permission: string,
    held: boolean,
  ) => Promise<void>;
}) {
  const { t } = useTranslation();
  const small = useSmallScreen();
  const narrow = useNarrow();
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
    workspaces: props.workspaces ?? [],
    onRename: (role, from) => ask({ kind: "rename", role }, from),
    onArchive: (role, from) => ask({ kind: "archive", role }, from),
    onRestore: (role) => run(() => props.onArchive(role.id, false)),
  };
  const toggle: Toggle = (role, permission, held, from) => {
    if (confirmsRevoke(role, held)) {
      ask({ kind: "revoke", role, permission }, from);
      return;
    }
    run(() => props.onPermission(role.id, permission.key, held));
  };
  const open = props.roles.filter((role) => !role.archived);
  const groups = permissionGroups(props.permissions, props.enabled);
  const shown = asked?.asking;
  const shownName =
    shown && shown.kind !== "create" ? roleName(t, shown.role) : "";
  return (
    <>
      <Header>
        <Button
          onClick={(event) => ask({ kind: "create" }, event.currentTarget)}
        >
          <PlusIcon aria-hidden="true" />
          {t("app.roles.create")}
        </Button>
      </Header>
      {failure ? <Failure>{errorMessage(t, failure)}</Failure> : null}
      {small ? (
        <ItemGroup
          role="list"
          aria-label={t("app.roles.list")}
          aria-busy={busy}
        >
          {props.roles.map((role) => (
            <RoleItem key={role.id} role={role} {...actions} />
          ))}
        </ItemGroup>
      ) : (
        <Table aria-label={t("app.roles.list")} aria-busy={busy}>
          <TableHeader>
            <TableRow>
              <TableHead scope="col">{t("app.roles.name")}</TableHead>
              <TableHead scope="col">{t("app.roles.held_by")}</TableHead>
              <TableHead scope="col">{t("app.roles.status")}</TableHead>
              <TableHead scope="col">
                <span className="sr-only">{t("app.members.actions")}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {props.roles.map((role) => (
              <RoleRow key={role.id} role={role} {...actions} />
            ))}
          </TableBody>
        </Table>
      )}
      <section className="flex flex-col gap-3">
        <div className="flex flex-col gap-1">
          <h2 className="text-lg font-semibold">
            {t("app.roles.permissions")}
          </h2>
          <p className="text-sm text-muted-foreground">
            {t("app.roles.permissions.description")}
          </p>
        </div>
        {groups.length === 0 || open.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {t("app.roles.permissions.none")}
          </p>
        ) : narrow ? (
          <PermissionForm
            groups={groups}
            roles={open}
            busy={busy}
            onToggle={toggle}
          />
        ) : (
          <PermissionGrid
            groups={groups}
            roles={open}
            busy={busy}
            onToggle={toggle}
          />
        )}
      </section>
      <Dialog
        open={asking !== null}
        onOpenChange={(next) => {
          if (!next) setAsking(null);
        }}
      >
        <DialogContent finalFocus={opener}>
          {shown?.kind === "archive" ? (
            <>
              <DialogHeader>
                <DialogTitle>
                  {t("app.roles.archive.title", { name: shownName })}
                </DialogTitle>
                <DialogDescription>
                  {t("app.roles.archive.description")}
                </DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <DialogClose render={<Button variant="secondary" />}>
                  {t("app.members.cancel")}
                </DialogClose>
                <Button
                  variant="destructive"
                  onClick={() => {
                    setAsking(null);
                    run(() => props.onArchive(shown.role.id, true));
                  }}
                >
                  {t("app.roles.archive")}
                </Button>
              </DialogFooter>
            </>
          ) : shown?.kind === "revoke" ? (
            <>
              <DialogHeader>
                <DialogTitle>
                  {t("app.roles.revoke.title", { name: shownName })}
                </DialogTitle>
                <DialogDescription>
                  {t("app.roles.revoke.description", {
                    count: shown.role.holders,
                    permission: permissionLabel(t, shown.permission),
                  })}
                </DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <DialogClose render={<Button variant="secondary" />}>
                  {t("app.members.cancel")}
                </DialogClose>
                <Button
                  variant="destructive"
                  onClick={() => {
                    setAsking(null);
                    run(() =>
                      props.onPermission(
                        shown.role.id,
                        shown.permission.key,
                        false,
                      ),
                    );
                  }}
                >
                  {t("app.roles.revoke")}
                </Button>
              </DialogFooter>
            </>
          ) : shown ? (
            <RoleForm
              key={asked.turn}
              title={
                shown.kind === "create"
                  ? t("app.roles.create.title")
                  : t("app.roles.rename.title", { name: shownName })
              }
              description={t(
                shown.kind === "create"
                  ? "app.roles.create.description"
                  : "app.roles.rename.description",
              )}
              submit={t(
                shown.kind === "create"
                  ? "app.roles.create"
                  : "app.roles.rename.save",
              )}
              // A starting name is not prefilled: saved as it is shown, it
              // would stay in one language for everyone.
              initial={shown.kind === "create" ? "" : (shown.role.name ?? "")}
              {...(shown.kind === "create" ? { copyable: open } : {})}
              onSave={async (name, copyFrom) => {
                if (shown.kind === "create") {
                  await props.onCreate(name, copyFrom);
                } else await props.onRename(shown.role.id, name);
                setAsking(null);
              }}
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
}

/** The roles page: the list and the grid, with changes sent to the server. */
export function RolesPage() {
  const { roles, permissions, enabled, workspaces } = route.useLoaderData();
  const { api } = route.useRouteContext();
  const router = useRouter();
  if (!api) return null;
  // Someone else may have changed the roles in the meantime.
  const after = async (step: Promise<unknown>) => {
    try {
      await step;
    } finally {
      await router.invalidate();
    }
  };
  return (
    <RoleList
      roles={roles}
      permissions={permissions}
      enabled={enabled}
      workspaces={workspaces}
      onCreate={(name, copyFrom) => after(createRole(api, name, copyFrom))}
      onRename={(roleId, name) => after(updateRole(api, roleId, { name }))}
      onArchive={(roleId, archived) =>
        after(updateRole(api, roleId, { archived }))
      }
      onPermission={(roleId, permission, held) =>
        after(setPermission(api, roleId, permission, held))
      }
    />
  );
}

export function RolesLoading() {
  return (
    <>
      <Header />
      <Loading />
    </>
  );
}

export function RolesFailed({ error }: ErrorComponentProps) {
  return (
    <>
      <Header />
      <Failed error={error} />
    </>
  );
}
