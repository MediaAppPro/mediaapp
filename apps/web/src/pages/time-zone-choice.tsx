// The choice of a time zone, on the settings pages that have one (#105,
// #202): a button that names it, and a searched list.
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Input,
  dateTimeFormat,
  useLocale,
} from "@mediaapp/ui";
import { CheckIcon, ChevronDownIcon } from "lucide-react";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { autoDirection } from "../items/labels.ts";

/**
 * The time zones on offer: the runtime's IANA names, with UTC and the one
 * saved, which a runtime may leave out of its list.
 */
export function timeZones(
  saved: string,
  supported: () => readonly string[] = () => Intl.supportedValuesOf("timeZone"),
): string[] {
  let names: readonly string[] = [];
  try {
    names = supported();
  } catch {
    // A runtime without the list offers what is known.
  }
  return [...new Set(["UTC", saved, ...names])].sort((a, b) =>
    a === "UTC" ? -1 : b === "UTC" ? 1 : a.localeCompare(b),
  );
}

/**
 * The device's time zone to offer at the top of the list, or undefined:
 * it is offered only while it is in the list and is not the one chosen.
 */
export function deviceChoice(
  zones: readonly string[],
  chosen: string,
  device: string | undefined,
): string | undefined {
  return device !== undefined && device !== chosen && zones.includes(device)
    ? device
    : undefined;
}

/** A time zone as people read it: `America/New York`. */
export const zoneLabel = (zone: string) => zone.replaceAll("_", " ");

/** The zones whose name holds every word of `query`, in any case. */
export function matchingZones(
  zones: readonly string[],
  query: string,
): string[] {
  const words = query
    .toLocaleLowerCase()
    .replaceAll("_", " ")
    .split(/[\s/]+/)
    .filter(Boolean);
  return zones.filter((zone) => {
    const name = zoneLabel(zone).toLocaleLowerCase();
    return words.every((word) => name.includes(word));
  });
}

/** The zone's offset from UTC now, in the language shown: `GMT+3`. */
function offsetOf(locale: string, zone: string): string {
  try {
    return (
      dateTimeFormat(locale, {
        timeZone: zone,
        timeZoneName: "shortOffset",
      })
        .formatToParts(new Date())
        .find((part) => part.type === "timeZoneName")?.value ?? ""
    );
  } catch {
    return "";
  }
}

/**
 * The time zone: a button that names it and opens the list, searched by
 * any part of a name, as a dialog or, below 1024px, a sheet.
 */
export function TimeZoneChoice(props: {
  /** The id of what names it: a heading, or its own `label`. */
  labelledBy: string;
  /** Shown in the button, where no heading names it. */
  label?: string;
  value: string;
  disabled?: boolean;
  /** The device's time zone, offered first (see `deviceChoice`). */
  device: string | undefined;
  /** Whether the last choice was refused, and the id of what says why. */
  invalid?: boolean;
  describedBy?: string | undefined;
  onChange: (zone: string) => void;
}) {
  const { t } = useTranslation();
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const zones = useMemo(() => timeZones(props.value), [props.value]);
  const shown = open ? matchingZones(zones, query) : [];
  // Offered above the list while nothing is searched.
  const device =
    query.trim() === ""
      ? deviceChoice(zones, props.value, props.device)
      : undefined;
  const offset = (zone: string) => offsetOf(locale, zone);
  const choose = (zone: string) => {
    setOpen(false);
    if (zone !== props.value) props.onChange(zone);
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setQuery("");
      }}
    >
      <Button
        variant="secondary"
        disabled={props.disabled ?? false}
        aria-labelledby={`${props.labelledBy} ${props.labelledBy}-value`}
        aria-invalid={props.invalid === true ? true : undefined}
        aria-describedby={props.describedBy}
        className="max-inline-full self-start"
        data-time-zone
        onClick={() => setOpen(true)}
      >
        {props.label === undefined ? null : (
          <span id={props.labelledBy} className="text-muted-foreground">
            {props.label}
          </span>
        )}
        <span id={`${props.labelledBy}-value`} className="flex min-inline-0">
          <bdi className="truncate">{zoneLabel(props.value)}</bdi>
        </span>
        <span className="text-muted-foreground">
          <bdi>{offset(props.value)}</bdi>
        </span>
        <ChevronDownIcon aria-hidden="true" />
      </Button>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("app.organization.time_zone")}</DialogTitle>
          <DialogDescription>
            {t("app.organization.time_zone.choose")}
          </DialogDescription>
        </DialogHeader>
        <Input
          autoFocus
          enterKeyHint="search"
          {...autoDirection(query)}
          data-time-zone-search
          autoComplete="off"
          spellCheck={false}
          aria-label={t("app.organization.time_zone.search")}
          placeholder={t("app.organization.time_zone.search")}
          value={query}
          onChange={(event) => setQuery(event.currentTarget.value)}
        />
        <div className="-mx-2 max-block-80 overflow-y-auto">
          {device === undefined ? null : (
            <button
              type="button"
              data-device-time-zone
              className="flex min-block-11 inline-full items-center gap-3 rounded-2xl px-4 py-1.5 text-start text-sm transition-colors duration-base ease-out hover:bg-tint focus-visible:bg-tint focus-visible:outline-none"
              onClick={() => choose(device)}
            >
              <span className="flex min-inline-0 flex-1 flex-col">
                <span className="font-medium">
                  {t("app.organization.time_zone.device")}
                </span>
                <span className="truncate text-muted-foreground">
                  <bdi>{zoneLabel(device)}</bdi>
                </span>
              </span>
              <bdi className="text-muted-foreground">{offset(device)}</bdi>
            </button>
          )}
          {shown.length === 0 ? (
            <p
              role="status"
              className="px-4 py-3 text-sm text-muted-foreground"
            >
              {t("app.organization.time_zone.none")}
            </p>
          ) : (
            <ul
              aria-label={t("app.organization.time_zone")}
              className="flex flex-col"
            >
              {shown.map((zone) => {
                const current = zone === props.value;
                return (
                  <li key={zone}>
                    <button
                      type="button"
                      aria-current={current ? "true" : undefined}
                      className="flex min-block-11 inline-full items-center gap-3 rounded-2xl px-4 text-start text-sm transition-colors duration-base ease-out hover:bg-tint focus-visible:bg-tint focus-visible:outline-none aria-[current=true]:font-medium"
                      onClick={() => choose(zone)}
                    >
                      {/* Aligned with the page, as names in Latin are. */}
                      <span className="min-inline-0 flex-1 truncate">
                        <bdi>{zoneLabel(zone)}</bdi>
                      </span>
                      <bdi className="text-muted-foreground">
                        {offset(zone)}
                      </bdi>
                      <CheckIcon
                        aria-hidden="true"
                        className={
                          current
                            ? "block-4 inline-4"
                            : "invisible block-4 inline-4"
                        }
                      />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
