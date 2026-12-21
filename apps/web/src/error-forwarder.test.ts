import type { Bootstrap } from "@mediaapp/shared";
import { errorIdsOf } from "./app.tsx";
import {
  EARLY_ERRORS_KEPT,
  type ErrorSink,
  type ErrorSource,
  createErrorForwarder,
} from "./error-forwarder.ts";

/** A window that only raises the events it is told to. */
function fakeWindow() {
  const listeners = new Map<string, Set<(event: Event) => void>>();
  const source: ErrorSource = {
    addEventListener(type, listener) {
      const set = listeners.get(type) ?? new Set();
      set.add(listener);
      listeners.set(type, set);
    },
    removeEventListener(type, listener) {
      listeners.get(type)?.delete(listener);
    },
  };
  const raise = (type: string, event: object) => {
    for (const listener of listeners.get(type) ?? []) {
      listener(event as Event);
    }
  };
  return {
    source,
    listening: () =>
      [...listeners.values()].reduce((count, set) => count + set.size, 0),
    error: (error: unknown) => raise("error", { error, message: "" }),
    rejection: (reason: unknown) => raise("unhandledrejection", { reason }),
  };
}

function fakeSink() {
  return {
    root: vi.fn<ErrorSink["root"]>(),
    report: vi.fn<ErrorSink["report"]>(),
    identify: vi.fn<ErrorSink["identify"]>(),
  };
}

const info = { componentStack: "\n    at Page" };

describe("the error forwarder", () => {
  function setUp() {
    const page = fakeWindow();
    const defaults = { report: vi.fn(), log: vi.fn() };
    const forwarder = createErrorForwarder(page.source, defaults);
    return { page, defaults, forwarder };
  }

  it("passes on the errors from before the SDK, in order, once it is ready", () => {
    const { page, forwarder } = setUp();
    const uncaught = new Error("uncaught");
    forwarder.rootOptions.onUncaughtError(uncaught, info);
    page.error(new Error("window"));
    page.rejection("rejected");
    forwarder.report(new Error("load failed"));

    const sink = fakeSink();
    forwarder.connect(sink);
    expect(sink.root).toHaveBeenCalledWith("uncaught", uncaught, info);
    expect(sink.report.mock.calls.map(([error]) => String(error))).toEqual([
      "Error: window",
      "rejected",
      "Error: load failed",
    ]);
  });

  it(`keeps only the first ${String(EARLY_ERRORS_KEPT)} errors`, () => {
    const { page, forwarder } = setUp();
    for (let index = 0; index < EARLY_ERRORS_KEPT + 5; index++) {
      page.error(new Error(String(index)));
    }
    const sink = fakeSink();
    forwarder.connect(sink);
    expect(sink.report).toHaveBeenCalledTimes(EARLY_ERRORS_KEPT);
    expect(String(sink.report.mock.calls.at(-1)?.[0])).toBe(
      `Error: ${String(EARLY_ERRORS_KEPT - 1)}`,
    );
  });

  it("keeps an error React passes on to the window once", () => {
    const { page, defaults, forwarder } = setUp();
    const error = new Error("render");
    // React's default for an uncaught error raises it on the window.
    defaults.report.mockImplementation((reported: unknown) => {
      page.error(reported);
    });
    forwarder.rootOptions.onUncaughtError(error, info);
    const sink = fakeSink();
    forwarder.connect(sink);
    expect(sink.root).toHaveBeenCalledTimes(1);
    expect(sink.report).not.toHaveBeenCalled();
  });

  it("does what React does without the hooks", () => {
    const { defaults, forwarder } = setUp();
    const [uncaught, caught, recoverable] = [1, 2, 3].map(
      (n) => new Error(String(n)),
    );
    forwarder.rootOptions.onUncaughtError(uncaught, info);
    forwarder.rootOptions.onCaughtError(caught, info);
    forwarder.rootOptions.onRecoverableError(recoverable, info);
    expect(defaults.report.mock.calls).toEqual([[uncaught], [recoverable]]);
    expect(defaults.log.mock.calls).toEqual([[caught]]);
  });

  it("hands the window over to the SDK and passes on every later error", () => {
    const { page, forwarder } = setUp();
    expect(page.listening()).toBe(2);
    const sink = fakeSink();
    forwarder.connect(sink);
    expect(page.listening()).toBe(0);
    const error = new Error("later");
    forwarder.rootOptions.onCaughtError(error, info);
    forwarder.report(error);
    expect(sink.root).toHaveBeenCalledWith("caught", error, info);
    expect(sink.report).toHaveBeenCalledWith(error);
  });

  it("tells the SDK who is signed in, also from before it was ready", () => {
    const { forwarder } = setUp();
    forwarder.identify({ userId: "u1" });
    const sink = fakeSink();
    forwarder.connect(sink);
    expect(sink.identify).toHaveBeenLastCalledWith({ userId: "u1" });
    forwarder.identify({ userId: "u1", orgId: "o1" });
    expect(sink.identify).toHaveBeenLastCalledWith({
      userId: "u1",
      orgId: "o1",
    });
  });

  it("drops everything and stops listening without a web DSN", () => {
    const { page, defaults, forwarder } = setUp();
    page.error(new Error("early"));
    forwarder.stop();
    expect(page.listening()).toBe(0);
    forwarder.rootOptions.onUncaughtError(new Error("late"), info);
    expect(defaults.report).toHaveBeenCalledTimes(1);
    const sink = fakeSink();
    forwarder.connect(sink);
    expect(sink.report).not.toHaveBeenCalled();
    expect(sink.root).not.toHaveBeenCalled();
  });
});

describe("errorIdsOf", () => {
  const user = { id: "u1", name: "Sara", email: "sara@example.test" };

  it("names the user and, in an organization, the organization", () => {
    expect(
      errorIdsOf({ status: "organizations", user, organizations: [] }),
    ).toEqual({ userId: "u1" });
    expect(
      errorIdsOf({
        status: "ready",
        user,
        bootstrap: { orgId: "o1" } as Bootstrap,
      }),
    ).toEqual({ userId: "u1", orgId: "o1" });
  });

  it("names no one when no one is signed in", () => {
    expect(errorIdsOf({ status: "signed-out" })).toEqual({});
    expect(errorIdsOf({ status: "setup" })).toEqual({});
    expect(errorIdsOf("failed")).toEqual({});
  });
});
