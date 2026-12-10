import {
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@mediaapp/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";

/** The two forms every MediaApp has: a bug report and feedback. */
export type ReportKind = "bug" | "feedback";

/**
 * The dialog behind "Report a bug" and "Send feedback". The forms have no
 * backend yet, so the dialog says so; the entries that open it are part of
 * the shell and are always there.
 */
export function ReportDialog(props: {
  kind: ReportKind | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  // Keeps the text in place while the dialog closes.
  const [shown, setShown] = useState<ReportKind>("bug");
  if (props.kind !== null && props.kind !== shown) setShown(props.kind);
  return (
    <Dialog
      open={props.kind !== null}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogContent data-report={shown}>
        <DialogHeader>
          <DialogTitle>{t(`app.report.${shown}`)}</DialogTitle>
          <DialogDescription>{t(`app.report.${shown}.soon`)}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose render={<Button variant="secondary" />}>
            {t("app.report.close")}
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
