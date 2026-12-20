// The roles of a workspace as a menu, for a member's role or a team's: the
// current one checked, those the caller may not give turned off with the
// reason under their name.
import { DropdownMenuRadioGroup, DropdownMenuRadioItem } from "@mediaapp/ui";
import { useTranslation } from "react-i18next";
import { type RoleOffer, roleName } from "../workspace-admin.ts";

/**
 * The roles as a menu: the current one checked, those the caller may not
 * give turned off with the reason under their name.
 */
export function RoleItems(props: {
  offers: readonly RoleOffer[];
  value: string;
  disabled?: boolean;
  onChoose: (roleId: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <DropdownMenuRadioGroup
      value={props.value}
      disabled={props.disabled ?? false}
      onValueChange={(value) => {
        if (value !== props.value) props.onChoose(value as string);
      }}
    >
      {props.offers.map(({ role, allowed }) => (
        <DropdownMenuRadioItem
          key={role.id}
          value={role.id}
          disabled={!allowed}
          closeOnClick
        >
          <span className="flex min-inline-0 flex-col">
            <bdi className="truncate">{roleName(t, role)}</bdi>
            {allowed ? null : (
              <span className="text-xs text-muted-foreground">
                {t("app.workspace.role.not_allowed")}
              </span>
            )}
          </span>
        </DropdownMenuRadioItem>
      ))}
    </DropdownMenuRadioGroup>
  );
}
