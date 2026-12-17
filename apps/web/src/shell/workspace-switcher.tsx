// The workspace switcher (#105, section 7). From 1024px wide: a square
// button under the logo with the workspace's initials, its full name in the
// tooltip. Below: the workspace's name above the title of a workspace-level
// page, and the list at the top of the "More" sheet. Nothing is drawn while
// the person can open one workspace only.
import {
  type Role,
  WORKSPACE_PERMISSIONS,
  type VisibleWorkspace,
} from "@mediaapp/shared";
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  PageHeaderLabel,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@mediaapp/ui";
import {
  Link,
  useLocation,
  useRouteContext,
  useRouter,
} from "@tanstack/react-router";
import { ChevronDownIcon, LayoutGridIcon, UsersIcon } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { isAdmin } from "../module-admin.ts";
import {
  openWorkspaces,
  switchedPath,
  workspaceNumberIn,
} from "../workspace-choice.ts";
import { workspaceName } from "../workspace-admin.ts";

/**
 * A workspace's initials for the rail: the first letters of its first two
 * words, or one letter in a script without capitals, whose letters join.
 */
export function initialsOf(name: string): string {
  const firsts = name
    .split(/[\s\-–—_.,·/]+/u)
    .map((word) => /[\p{L}\p{N}]/u.exec(word)?.[0])
    .filter((letter) => letter !== undefined);
  const [first = "", second] = firsts;
  const joins =
    /\p{L}/u.test(first) &&
    first.toLocaleUpperCase() === first.toLocaleLowerCase();
  return (second && !joins ? first + second : first).toLocaleUpperCase();
}

/** What the switcher offers, or null when it is not shown. */
export interface WorkspaceSwitch {
  /** The workspaces the person can switch to, in their order. */
  workspaces: VisibleWorkspace[];
  current: VisibleWorkspace;
  /** Works in `workspace` from now on, on the same kind of page. */
  choose: (workspace: VisibleWorkspace) => void;
}

/**
 * The switcher's list and choice. Switching on a workspace-level page
 * opens the same kind of page in the other workspace; any other page stays
 * where it is.
 */
export function useWorkspaceSwitch(): WorkspaceSwitch | null {
  const { workspace, workspaces, switchWorkspace, navigation } =
    useRouteContext({
      from: "__root__",
    });
  const router = useRouter();
  const pathname = useLocation({ select: (location) => location.pathname });
  const open = openWorkspaces(workspaces);
  if (!workspace || open.length < 2) return null;
  return {
    workspaces: open,
    current: workspace,
    choose: (chosen) => {
      if (chosen.id === workspace.id) return;
      if (workspaceNumberIn(pathname) === undefined) {
        switchWorkspace?.(chosen.id);
      } else {
        // The page's own address switches (see router.tsx).
        void router.navigate({
          to: switchedPath(pathname, chosen.number, navigation) as never,
        });
      }
    },
  };
}

/** The pages about workspaces the switcher leads to. */
export interface WorkspaceManagement {
  /** Settings → Workspaces, for owners and admins. */
  workspaces: boolean;
  /** The current workspace's number, when its members can be managed. */
  members?: number;
}

/**
 * What the switcher leads to: every workspace for owners and admins, who
 * reach any workspace's members from there; the current workspace's
 * members for one who holds `workspace.members.manage` in it.
 */
export function workspaceManagement(input: {
  role: Role;
  permissions: readonly string[];
  workspace?: { number: number };
}): WorkspaceManagement {
  if (isAdmin(input.role)) return { workspaces: true };
  const { workspace } = input;
  return workspace &&
    input.permissions.includes(WORKSPACE_PERMISSIONS.manageMembers)
    ? { workspaces: false, members: workspace.number }
    : { workspaces: false };
}

/** `workspaceManagement` for the signed-in person. */
export function useWorkspaceManagement(): WorkspaceManagement {
  return workspaceManagement(useRouteContext({ from: "__root__" }));
}

/** The menu of workspaces, opened by `trigger`; a sheet below 1024px. */
function WorkspaceMenu(props: {
  offer: WorkspaceSwitch;
  trigger: ReactNode;
  side: "inline-end" | "bottom";
}) {
  const { t } = useTranslation();
  const { offer } = props;
  const manage = useWorkspaceManagement();
  return (
    <DropdownMenu>
      {props.trigger}
      <DropdownMenuContent
        side={props.side}
        align="start"
        className="min-inline-72 max-inline-[min(24rem,calc(100vi-2rem))]"
      >
        <DropdownMenuGroup>
          <DropdownMenuLabel>{t("app.workspaces.title")}</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={offer.current.id}
            onValueChange={(id: string) => {
              const chosen = offer.workspaces.find((one) => one.id === id);
              if (chosen) offer.choose(chosen);
            }}
          >
            {offer.workspaces.map((workspace) => (
              <DropdownMenuRadioItem key={workspace.id} value={workspace.id}>
                {/* The name in its own direction, placed as the menu reads. */}
                <span className="min-inline-0 flex-1 py-2 break-words">
                  <bdi dir="auto">{workspaceName(t, workspace)}</bdi>
                </span>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
        {manage.workspaces || manage.members !== undefined ? (
          <>
            <DropdownMenuSeparator />
            {manage.members === undefined ? null : (
              <DropdownMenuItem
                render={
                  <Link
                    to="/settings/workspaces/$number"
                    params={{ number: String(manage.members) }}
                  />
                }
              >
                <UsersIcon />
                {t("app.switcher.manage_members")}
              </DropdownMenuItem>
            )}
            {manage.workspaces ? (
              <DropdownMenuItem render={<Link to="/settings/workspaces" />}>
                <LayoutGridIcon />
                {t("app.switcher.manage_workspaces")}
              </DropdownMenuItem>
            ) : null}
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The switcher on the rail, under the logo. */
export function RailSwitcher() {
  const { t } = useTranslation();
  const offer = useWorkspaceSwitch();
  if (!offer) return null;
  const name = workspaceName(t, offer.current);
  return (
    <WorkspaceMenu
      offer={offer}
      side="inline-end"
      trigger={
        <Tooltip>
          <TooltipTrigger
            render={
              <DropdownMenuTrigger
                render={
                  <Button
                    variant="secondary"
                    aria-label={t("app.switcher.label", { name })}
                    data-workspace-switcher=""
                    className="block-12 inline-12 rounded-xl text-sm font-semibold"
                  />
                }
              />
            }
          >
            <span aria-hidden="true">{initialsOf(name)}</span>
          </TooltipTrigger>
          <TooltipContent side="inline-end">
            <bdi dir="auto">{name}</bdi>
          </TooltipContent>
        </Tooltip>
      }
    />
  );
}

/**
 * The workspace's name above the page's title, below 1024px; a tap opens
 * the list in a sheet. A long name is cut with an ellipsis here and shown
 * in full in the list.
 */
function WorkspaceLabel(props: { offer: WorkspaceSwitch }) {
  const { t } = useTranslation();
  const name = workspaceName(t, props.offer.current);
  return (
    <WorkspaceMenu
      offer={props.offer}
      side="bottom"
      trigger={
        <DropdownMenuTrigger
          aria-label={t("app.switcher.label", { name })}
          data-workspace-switcher=""
          className="-mx-1 flex max-inline-full min-inline-0 items-center gap-0.5 self-start rounded-md px-1 type-label text-muted-foreground transition-colors duration-fast ease-out hover:text-foreground"
        >
          <bdi dir="auto" className="min-inline-0 truncate">
            {name}
          </bdi>
          <ChevronDownIcon
            aria-hidden="true"
            className="block-3.5 inline-3.5 shrink-0"
          />
        </DropdownMenuTrigger>
      }
    />
  );
}

/**
 * Around a workspace-level page: puts the workspace's name above its title
 * below 1024px, when there is more than one to choose from.
 */
export function WorkspaceArea(props: { children: ReactNode }) {
  const offer = useWorkspaceSwitch();
  return (
    <PageHeaderLabel.Provider
      value={offer ? <WorkspaceLabel offer={offer} /> : null}
    >
      {props.children}
    </PageHeaderLabel.Provider>
  );
}
