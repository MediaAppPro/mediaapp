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
  DropdownMenuSegment,
  DropdownMenuSegments,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  useLocale,
} from "@mediaapp/ui";
import { Link } from "@tanstack/react-router";
import {
  BugIcon,
  CircleUserIcon,
  LanguagesIcon,
  LogOutIcon,
  MessageSquareIcon,
  PaletteIcon,
} from "lucide-react";
import { type ReactNode, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { errorMessage } from "../explain.ts";
import { useChooseLocale } from "../language.ts";
import type { Theme } from "../preferences.ts";
import {
  APPEARANCES,
  languagesFit,
  personInitials,
} from "./account-choices.ts";
import type { ReportKind } from "./feedback.tsx";
import { useThemeChoice } from "./theme-choice.ts";
import { RailTrigger } from "./rail-trigger.tsx";

/** A row of the menu that offers a choice: its icon, its name, the choice. */
function ChoiceRow(props: {
  id: string;
  icon: ReactNode;
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="flex min-block-12 items-center gap-2.5 ps-3 pe-1 text-sm [&>svg]:block-4.5 [&>svg]:inline-4.5 [&>svg]:shrink-0">
      {props.icon}
      <span id={props.id} className="min-inline-0 flex-1">
        {props.label}
      </span>
      {props.children}
    </div>
  );
}

/**
 * The account button at the end of the rail and its menu (#151), one level
 * deep: who is signed in and their role, their profile, the colour scheme
 * and the language as choices in the row, the bug report and feedback
 * entries, and "Sign out". The two report entries are part of the shell and
 * have no setting that hides them.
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
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLSpanElement>(null);
  const themeId = useId();
  const languageId = useId();
  const initials = user ? personInitials(user.name) : "";

  return (
    <>
      <DropdownMenu open={open} onOpenChange={setOpen}>
        <RailTrigger
          open={open}
          anchor={anchor}
          label={t("app.account.label")}
          render={
            <DropdownMenuTrigger
              data-account-trigger=""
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
          {initials ? (
            <span aria-hidden="true">{initials}</span>
          ) : (
            <CircleUserIcon />
          )}
        </RailTrigger>
        <DropdownMenuContent
          side="inline-end"
          align="end"
          anchor={anchor}
          className="min-inline-72"
        >
          <DropdownMenuGroup>
            <DropdownMenuLabel className="flex items-center gap-3">
              {initials ? (
                <span
                  aria-hidden="true"
                  className="flex block-10 inline-10 shrink-0 items-center justify-center rounded-full bg-block text-sm font-semibold text-foreground inset-shadow-rim"
                >
                  {initials}
                </span>
              ) : null}
              <span className="flex min-inline-0 flex-col gap-0.5">
                {user ? (
                  <>
                    <bdi className="max-inline-full self-start truncate text-sm font-semibold text-foreground">
                      {user.name}
                    </bdi>
                    <bdi className="max-inline-full self-start truncate">
                      {user.email}
                    </bdi>
                  </>
                ) : null}
                <span>{t(`app.role.${props.role}`)}</span>
              </span>
            </DropdownMenuLabel>
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuItem render={<Link to="/account/profile" />}>
            <CircleUserIcon />
            {t("app.profile.title")}
          </DropdownMenuItem>
          <ChoiceRow
            id={themeId}
            icon={<PaletteIcon aria-hidden="true" />}
            label={t("app.theme.label")}
          >
            <DropdownMenuSegments
              aria-labelledby={themeId}
              value={theme}
              onValueChange={(value) => chooseTheme(value as Theme)}
            >
              {APPEARANCES.map(({ theme: option, Icon }) => (
                <DropdownMenuSegment
                  key={option}
                  value={option}
                  aria-label={t(`app.theme.${option}`)}
                >
                  <Icon aria-hidden="true" />
                </DropdownMenuSegment>
              ))}
            </DropdownMenuSegments>
          </ChoiceRow>
          {languagesFit() ? (
            <ChoiceRow
              id={languageId}
              icon={<LanguagesIcon aria-hidden="true" />}
              label={t("app.language.label")}
            >
              <DropdownMenuSegments
                aria-labelledby={languageId}
                value={locale}
                onValueChange={(value) => {
                  void chooseLocale(value as Locale).then((changed) =>
                    setLanguageFailed(!changed),
                  );
                }}
              >
                {LOCALES.map((option) => (
                  <DropdownMenuSegment
                    key={option}
                    value={option}
                    lang={option}
                    aria-label={t(`app.language.${option}`)}
                  >
                    {t(`app.language.${option}.short`)}
                  </DropdownMenuSegment>
                ))}
              </DropdownMenuSegments>
            </ChoiceRow>
          ) : (
            <DropdownMenuItem render={<Link to="/account/profile" />}>
              <LanguagesIcon />
              {t("app.language.label")}
            </DropdownMenuItem>
          )}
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
