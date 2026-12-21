// Errors from the start of the page until Sentry's SDK has loaded (#140).
// React's root hooks are set when the root is created, before the SDK's
// chunk has arrived (it is loaded only when the server hands out a web
// DSN), so they report to this forwarder. It keeps the first few errors and
// passes them on once the SDK is ready, then passes on every later one.
// Nothing here imports Sentry: this file is part of the entry chunk.
/** How many errors are kept until the SDK is ready; later ones are dropped. */
export const EARLY_ERRORS_KEPT = 10;

/** What React's root hooks pass with an error. */
export interface RootErrorInfo {
  componentStack?: string | undefined;
}

/** Which React root hook an error came through. */
export type RootErrorKind = "uncaught" | "caught" | "recoverable";

/** Who is signed in, for the tags of the browser's events. */
export interface ErrorIds {
  userId?: string;
  orgId?: string;
}

/** What the SDK's chunk provides once it has loaded. */
export interface ErrorSink {
  /** An error from one of React's root hooks, with its component stack. */
  root(kind: RootErrorKind, error: unknown, info: RootErrorInfo): void;
  /** Any other error: one nothing caught, or one the app reports itself. */
  report(error: unknown): void;
  /** Who is signed in now; empty when no one is. */
  identify(ids: ErrorIds): void;
}

/** React's root hooks, as `createRoot` takes them. */
export interface RootErrorOptions {
  onUncaughtError(error: unknown, info: RootErrorInfo): void;
  onCaughtError(error: unknown, info: RootErrorInfo): void;
  onRecoverableError(error: unknown, info: RootErrorInfo): void;
}

export interface ErrorForwarder extends Omit<ErrorSink, "root"> {
  /** For `createRoot`. Each also does what React does without it. */
  readonly rootOptions: RootErrorOptions;
  /**
   * The SDK is ready: the errors kept so far are passed on, and from now on
   * every error. The SDK's own handlers take over the window's events.
   */
  connect(sink: ErrorSink): void;
  /** No error reporting: what was kept is dropped, and nothing more is. */
  stop(): void;
}

/** Where errors nothing caught arrive: the window. */
export interface ErrorSource {
  addEventListener(
    type: "error" | "unhandledrejection",
    listener: (event: Event) => void,
  ): void;
  removeEventListener(
    type: "error" | "unhandledrejection",
    listener: (event: Event) => void,
  ): void;
}

/** What React does with each kind of error when no hook is given. */
export interface RootErrorDefaults {
  /** Uncaught and recoverable errors: the window's `reportError`. */
  report(error: unknown): void;
  /** Errors an error boundary caught: the console. */
  log(error: unknown): void;
}

type Kept =
  | { kind: RootErrorKind; error: unknown; info: RootErrorInfo }
  | { kind: "report"; error: unknown };

export function createErrorForwarder(
  source: ErrorSource,
  defaults: RootErrorDefaults,
): ErrorForwarder {
  let kept: Kept[] = [];
  // The same error can arrive twice: React's uncaught hook passes it to
  // `reportError`, which raises it on the window again.
  const seen = new WeakSet<object>();
  let ids: ErrorIds = {};
  let sink: ErrorSink | undefined;
  let stopped = false;

  function keep(item: Kept): void {
    if (stopped) return;
    if (typeof item.error === "object" && item.error !== null) {
      if (seen.has(item.error)) return;
      seen.add(item.error);
    }
    if (kept.length < EARLY_ERRORS_KEPT) kept.push(item);
  }

  const onError = (event: Event) => {
    const { error, message } = event as ErrorEvent;
    keep({ kind: "report", error: error ?? message });
  };
  const onRejection = (event: Event) => {
    keep({ kind: "report", error: (event as PromiseRejectionEvent).reason });
  };
  source.addEventListener("error", onError);
  source.addEventListener("unhandledrejection", onRejection);
  function stopListening(): void {
    source.removeEventListener("error", onError);
    source.removeEventListener("unhandledrejection", onRejection);
  }

  // The hook passes the error on before React's default runs, so the SDK
  // has it with its component stack; the SDK ignores the same error when
  // `reportError` raises it on the window.
  function root(kind: RootErrorKind) {
    return (error: unknown, info: RootErrorInfo) => {
      if (sink) sink.root(kind, error, info);
      else keep({ kind, error, info });
      if (kind === "caught") defaults.log(error);
      else defaults.report(error);
    };
  }

  return {
    rootOptions: {
      onUncaughtError: root("uncaught"),
      onCaughtError: root("caught"),
      onRecoverableError: root("recoverable"),
    },
    report(error) {
      if (sink) sink.report(error);
      else keep({ kind: "report", error });
    },
    identify(next) {
      ids = next;
      sink?.identify(next);
    },
    connect(next) {
      if (stopped || sink) return;
      stopListening();
      sink = next;
      next.identify(ids);
      const early = kept;
      kept = [];
      for (const item of early) {
        if (item.kind === "report") next.report(item.error);
        else next.root(item.kind, item.error, item.info);
      }
    },
    stop() {
      stopListening();
      stopped = true;
      kept = [];
    },
  };
}
