import { LOCALES, type Locale, type Role } from "@mediaapp/shared";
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
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  useLocale,
} from "@mediaapp/ui";
import {
  BugIcon,
  LanguagesIcon,
  MessageSquareIcon,
  SunMoonIcon,
  UserIcon,
} from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  THEMES,
  type Theme,
  applyTheme,
  deviceStore,
  saveLocale,
  saveTheme,
  themeOf,
} from "../preferences.ts";
import type { ReportKind } from "./feedback.tsx";

/**
 * The account button at the end of the rail and its menu: the user's role,
 * the language, the colour scheme, and the bug report and feedback entries.
 * Those two are part of the shell and have no setting that hides them.
 */
export function AccountMenu(props: {
  role: Role;
  onReport: (kind: ReportKind) => void;
}) {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const [theme, setTheme] = useState<Theme>(() =>
    typeof document === "undefined"
      ? "system"
      : themeOf(document.documentElement),
  );

  function chooseLocale(next: Locale) {
    saveLocale(deviceStore(), next);
    // Loads the new language's messages, then everything shown re-renders;
    // the page's direction follows in `App`.
    void i18n.changeLanguage(next);
  }

  function chooseTheme(next: Theme) {
    setTheme(next);
    saveTheme(deviceStore(), next);
    applyTheme(document.documentElement, next);
  }

  return (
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
          <DropdownMenuLabel>{t(`app.role.${props.role}`)}</DropdownMenuLabel>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <LanguagesIcon />
            {t("app.language.label")}
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            <DropdownMenuRadioGroup
              value={locale}
              onValueChange={(value) => chooseLocale(value as Locale)}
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
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
