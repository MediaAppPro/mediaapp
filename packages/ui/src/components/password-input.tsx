import * as React from "react";
import { EyeIcon, EyeOffIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { cn } from "cn";

import { Button } from "./button.tsx";
import { useFieldDisabled } from "./field.tsx";
import { Input } from "./input.tsx";
import { UI_NAMESPACE } from "../messages.ts";

/**
 * A password field with a button that shows what was typed. A password is
 * written left to right in every language, so the field is too; the button
 * stays at the end of the line of the page around it.
 */
function PasswordInput({
  className,
  ...props
}: Omit<React.ComponentProps<"input">, "type" | "dir">) {
  const { t } = useTranslation(UI_NAMESPACE);
  const [shown, setShown] = React.useState(false);
  // Disabled with the field, as the control is.
  const disabled = useFieldDisabled() || (props.disabled ?? false);
  const Icon = shown ? EyeOffIcon : EyeIcon;
  return (
    <div data-slot="password-input" className="relative">
      <Input
        type={shown ? "text" : "password"}
        dir="ltr"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        className={cn("pe-12 rtl:ps-12 rtl:pe-4", className)}
        {...props}
      />
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label={t(shown ? "ui.password.hide" : "ui.password.show")}
        aria-pressed={shown}
        disabled={disabled}
        onClick={() => setShown((value) => !value)}
        className="absolute inset-y-0 end-0 text-muted-foreground hover:scale-100 hover:text-foreground"
      >
        <Icon />
      </Button>
    </div>
  );
}

export { PasswordInput };
