// What a page shows while its content is on its way, and when it did not
// arrive. The router uses both for every page that brings none of its own,
// a module's included.
import { Button } from "@mediaapp/ui";
import { useRouter } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { ApiError } from "../api.ts";
import { errorMessage, notDownloaded } from "../explain.ts";
import { Failure } from "./entry.tsx";

/**
 * The line shown while a page waits. The router shows it only after a wait
 * of a second, so an answer that comes quickly flashes nothing.
 */
export function Loading() {
  const { t } = useTranslation();
  return (
    <p role="status" className="text-sm text-muted-foreground">
      {t("app.loading")}
    </p>
  );
}

/**
 * Says why a page could not be shown, with the way to try again.
 *
 * A refusal or silence of the server is asked again in place. Anything else
 * is the app's own: code of the page that did not arrive, or a fault in it.
 * Asking the server again changes neither, so the app is loaded again, and
 * only when the person presses the button.
 */
export function Failed({ error }: { error: unknown }) {
  const { t } = useTranslation();
  const router = useRouter();
  const answered = error instanceof ApiError;
  return (
    <>
      <Failure>
        {answered
          ? errorMessage(t, error)
          : t(
              notDownloaded(error)
                ? "app.page_failed.download"
                : "app.page_failed",
            )}
      </Failure>
      <div>
        <Button
          variant="secondary"
          onClick={() => {
            if (answered) void router.invalidate();
            else window.location.reload();
          }}
        >
          {t(answered ? "app.retry" : "app.reload")}
        </Button>
      </div>
    </>
  );
}
