// The table of notification settings (#202): a row for each type, grouped by
// module, and a column for each channel the server names. A person's settings
// and the organization's rules are the same table with another control in its
// cells. A channel added later is a column here with nothing to change but
// its name in the messages.
import {
  Item,
  ItemContent,
  ItemGroup,
  ItemTitle,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  useSmallScreen,
} from "@mediaapp/ui";
import type { TFunction } from "i18next";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { type NotificationKinds, kindOf, messagesOf } from "./kinds.ts";

/** A type the table has a row for. */
export interface TypeRow {
  /** The full key, `<module-id>.<type>`. */
  type: string;
  moduleId: string;
}

/** The types the app has words for; the server may list others. */
export function knownTypes<Row extends TypeRow>(
  kinds: NotificationKinds,
  rows: readonly Row[],
): Row[] {
  return rows.filter((row) => kindOf(kinds, row) !== undefined);
}

/** A channel's name, or its id while the app has no name for it. */
export const channelName = (t: TFunction, channel: string): string =>
  t(`app.notifications.channel.${channel}`, { defaultValue: channel });

/** A type's label, from its module's messages. */
function typeLabel(t: TFunction, { type, moduleId }: TypeRow): string {
  const { ns, prefix } = messagesOf(moduleId);
  const name = type.slice(moduleId.length + 1);
  return t(`${prefix}.notifications.${name}.label`, { ns });
}

/** The table, or below 1024px a list with the channels under each type. */
export function NotificationTable<Row extends TypeRow>(props: {
  /** The id of the heading that names the table. */
  labelledBy: string;
  channels: readonly string[];
  rows: readonly Row[];
  /** The control of one cell; `name` says the type and the channel. */
  cell: (row: Row, channel: string, name: string) => ReactNode;
}) {
  const { t } = useTranslation();
  const small = useSmallScreen();
  const { channels, rows } = props;
  // In the order the server lists them.
  const groups = [...new Set(rows.map((row) => row.moduleId))].map(
    (moduleId) => {
      const { ns, prefix } = messagesOf(moduleId);
      return {
        moduleId,
        name: t(`${prefix}.name`, { ns, defaultValue: moduleId }),
        rows: rows.filter((row) => row.moduleId === moduleId),
      };
    },
  );
  const cell = (row: Row, channel: string) =>
    props.cell(
      row,
      channel,
      t("app.notifications.cell", {
        type: typeLabel(t, row),
        channel: channelName(t, channel),
      }),
    );
  if (small) {
    return groups.map((group) => (
      <div key={group.moduleId} className="flex flex-col gap-2">
        <h3 className="ps-1 text-sm font-semibold text-muted-foreground">
          {group.name}
        </h3>
        <ItemGroup role="list" aria-label={group.name}>
          {group.rows.map((row) => (
            <Item key={row.type} role="listitem">
              <ItemContent className="gap-2">
                <ItemTitle className="font-normal whitespace-normal">
                  {typeLabel(t, row)}
                </ItemTitle>
                {channels.map((channel) => (
                  <div
                    key={channel}
                    data-channel={channel}
                    className="flex min-block-11 items-center justify-between gap-3"
                  >
                    <span className="text-sm text-muted-foreground">
                      {channelName(t, channel)}
                    </span>
                    {cell(row, channel)}
                  </div>
                ))}
              </ItemContent>
            </Item>
          ))}
        </ItemGroup>
      </div>
    ));
  }
  return (
    <Table aria-labelledby={props.labelledBy}>
      <TableHeader>
        <TableRow>
          <TableHead scope="col">{t("app.notifications.type")}</TableHead>
          {channels.map((channel) => (
            <TableHead key={channel} scope="col" data-channel={channel}>
              {channelName(t, channel)}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      {groups.map((group) => (
        <TableBody key={group.moduleId}>
          <TableRow className="hover:bg-transparent">
            <TableHead
              scope="rowgroup"
              colSpan={channels.length + 1}
              className="text-sm font-semibold"
            >
              {group.name}
            </TableHead>
          </TableRow>
          {group.rows.map((row) => (
            <TableRow key={row.type}>
              <TableHead
                scope="row"
                className="py-3 text-sm font-normal whitespace-normal text-foreground"
              >
                {typeLabel(t, row)}
              </TableHead>
              {channels.map((channel) => (
                <TableCell key={channel} className="whitespace-normal">
                  {cell(row, channel)}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      ))}
    </Table>
  );
}
