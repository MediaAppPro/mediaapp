import {
  LOCALES,
  type Locale,
  type Role,
  type SessionUser,
} from "@mediaapp/shared";
import {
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
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  useLocale,
} from "@mediaapp/ui";
import { Link } from "@tanstack/react-router";
import {
  BellIcon,
  BugIcon,
  CircleUserIcon,
  LanguagesIcon,
  LogOutIcon,
  MessageSquareIcon,
  SunMoonIcon,
  UserIcon,
  UsersIcon,
  UsersRoundIcon,
} from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { errorMessage } from "../explain.ts";
import { useChooseLocale } from "../language.ts";
import { THEMES, type Theme } from "../preferences.ts";
import type { ReportKind } from "./feedback.tsx";
import { useThemeChoice } from "./theme-choice.ts";
import {
  useWorkspaceManagement,
  useWorkspaceSwitch,
} from "./workspace-switcher.tsx";

/**
 * The account button at the end of the rail and its menu: who is signed in
 * and their role, their profile and notification settings, the language,
 * the colour scheme, the bug report and feedback entries, and "Sign out".
 * The two report entries are part of the shell and have no setting that
 * hides them.
 */
export function AccountMenu(props: {
  role: Role;
  /** Absent where there is no session, as on the preview page. */
  user?: SessionUser;
  onSignOut?: () => Promise<void>;
  onReport: (kind: ReportKind) => void;
}) {
  const { t } = useTranslation();
  const locale = useLocale();
  // A language or colour scheme the profile did not take: it is still
  // shown, until the app loads again.
  const [unsaved, setUnsaved] = useState<unknown>(null);
  const [shownUnsaved, setShownUnsaved] = useState<unknown>(null);
  if (unsaved !== null && unsaved !== shownUnsaved) setShownUnsaved(unsaved);
  const chooseLocale = useChooseLocale(setUnsaved);
  const [signOutFailure, setSignOutFailure] = useState<unknown>(null);
  // The chosen language's messages did not arrive: it is not shown.
  const [languageFailed, setLanguageFailed] = useState(false);
  // Keeps the sentence in place while the dialog closes.
  const [shownFailure, setShownFailure] = useState<unknown>(null);
  if (signOutFailure !== null && signOutFailure !== shownFailure) {
    setShownFailure(signOutFailure);
  }
  const { user, onSignOut } = props;
  const [theme, chooseTheme] = useThemeChoice(setUnsaved);
  // A workspace's members, for one who manages them there. The switcher
  // offers them when it is shown; with one workspace, this menu does.
  const switcher = useWorkspaceSwitch();
  const { members } = useWorkspaceManagement();
  const manageMembers = switcher ? undefined : members[0]?.number;

  return (
    <>
      <DropdownMenu>
        <Tooltip>
          <TooltipTrigger
            render={
              <DropdownMenuTrigger
                render={
                  <Button
                    size="icon"
                    aria-label={t("app.account.label")}
                    className="bg-accent text-accent-foreground"
                  />
                }
              />
            }
          >
            <UserIcon />
          </TooltipTrigger>
          <TooltipContent side="inline-end">
            {t("app.account.label")}
          </TooltipContent>
        </Tooltip>
        <DropdownMenuContent
          side="inline-end"
          align="end"
          className="min-inline-56"
        >
          <DropdownMenuGroup>
            <DropdownMenuLabel className="flex flex-col gap-0.5">
              {user ? (
                <>
                  <span className="truncate text-sm font-semibold text-foreground">
                    {user.name}
                  </span>
                  <bdi className="truncate">{user.email}</bdi>
                </>
              ) : null}
              <span>{t(`app.role.${props.role}`)}</span>
            </DropdownMenuLabel>
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuItem render={<Link to="/account/profile" />}>
            <CircleUserIcon />
            {t("app.profile.title")}
          </DropdownMenuItem>
          <DropdownMenuItem render={<Link to="/account/notifications" />}>
            <BellIcon />
            {t("app.notifications.settings.title")}
          </DropdownMenuItem>
          <DropdownMenuItem render={<Link to="/settings/teams" />}>
            <UsersRoundIcon />
            {t("app.teams.title")}
          </DropdownMenuItem>
          {manageMembers === undefined ? null : (
            <DropdownMenuItem
              render={
                <Link
                  to="/settings/workspaces/$number"
                  params={{ number: String(manageMembers) }}
                />
              }
            >
              <UsersIcon />
              {t("app.switcher.manage_members")}
            </DropdownMenuItem>
          )}
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <LanguagesIcon />
              {t("app.language.label")}
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <DropdownMenuRadioGroup
                value={locale}
                onValueChange={(value) => {
                  void chooseLocale(value as Locale).then((changed) =>
                    setLanguageFailed(!changed),
                  );
                }}
              >
                {LOCALES.map((option) => (
                  <DropdownMenuRadioItem
                    key={option}
                    value={option}
                    lang={option}
                  >
                    {t(`app.language.${option}`)}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <SunMoonIcon />
              {t("app.theme.label")}
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <DropdownMenuRadioGroup
                value={theme}
                onValueChange={(value) => chooseTheme(value as Theme)}
              >
                {THEMES.map((option) => (
                  <DropdownMenuRadioItem key={option} value={option}>
                    {t(`app.theme.${option}`)}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={() => props.onReport("bug")}>
            <BugIcon />
            {t("app.report.bug")}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => props.onReport("feedback")}>
            <MessageSquareIcon />
            {t("app.report.feedback")}
          </DropdownMenuItem>
          {onSignOut ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onClick={() => {
                  onSignOut().catch((error: unknown) =>
                    setSignOutFailure(error),
                  );
                }}
              >
                <LogOutIcon className="rtl:-scale-x-100" />
                {t("app.sign_out")}
              </DropdownMenuItem>
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
      <Dialog
        open={languageFailed}
        onOpenChange={(open) => {
          if (!open) setLanguageFailed(false);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("app.language.failed.title")}</DialogTitle>
            <DialogDescription>{t("app.language.failed")}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose render={<Button variant="secondary" />}>
              {t("app.report.close")}
            </DialogClose>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog
        open={unsaved !== null}
        onOpenChange={(open) => {
          if (!open) setUnsaved(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("app.profile.unsaved")}</DialogTitle>
            <DialogDescription>
              {errorMessage(t, shownUnsaved)}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose render={<Button variant="secondary" />}>
              {t("app.report.close")}
            </DialogClose>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog
        open={signOutFailure !== null}
        onOpenChange={(open) => {
          if (!open) setSignOutFailure(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("app.sign_out.failed")}</DialogTitle>
            <DialogDescription>
              {errorMessage(t, shownFailure)}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose render={<Button variant="secondary" />}>
              {t("app.report.close")}
            </DialogClose>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
