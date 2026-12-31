// Full screen for one area of a page (#173): it covers the window, and the
// browser gives it the whole screen where it can. The page stays what it is,
// so nothing in the area starts again, and what opens from it (a menu, a
// tooltip) shows above it.
import {
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";

const FOCUSABLE =
  'a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])';

/** What the Tab key stops at inside `area`, in order. */
function stopsIn(area: HTMLElement): HTMLElement[] {
  return [...area.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    (element) =>
      element.tabIndex >= 0 &&
      !element.matches(":disabled, [data-guard]") &&
      element.checkVisibility(),
  );
}

export interface FullScreen {
  on: boolean;
  toggle: () => void;
  /** For what stands before the area's content, and after it. */
  guard: (edge: "start" | "end") => {
    tabIndex: 0;
    "aria-hidden": true;
    "data-guard": true;
    onFocus: () => void;
  };
}

export function useFullScreen(area: RefObject<HTMLElement | null>): FullScreen {
  const [on, setOn] = useState(false);
  /** The same, for an answer of the browser that comes later. */
  const wanted = useRef(false);

  const leave = useCallback(() => {
    wanted.current = false;
    setOn(false);
  }, []);

  const toggle = () => {
    if (on) {
      leave();
      return;
    }
    wanted.current = true;
    setOn(true);
    // Asked for the whole document, or menus would open behind the area. A
    // browser that has no such thing (an iPhone) or refuses it leaves the
    // area covering the window.
    const root = document.documentElement as Partial<HTMLElement>;
    void root.requestFullscreen
      ?.call(document.documentElement)
      .then(() => {
        if (!wanted.current) return document.exitFullscreen();
      })
      .catch(() => undefined);
  };

  useEffect(() => {
    if (!on) return;
    // The rest of the page is out of reach meanwhile. What opens from the
    // area is a child of the body, and is not touched.
    const others: HTMLElement[] = [];
    const around: HTMLElement[] = [];
    for (
      let at = area.current;
      at?.parentElement && at.parentElement !== document.body;
      at = at.parentElement
    ) {
      around.push(at.parentElement);
    }
    const shut = () => {
      for (const other of around.flatMap(({ children }) => [...children])) {
        if (
          other instanceof HTMLElement &&
          !other.inert &&
          !other.contains(area.current)
        ) {
          other.inert = true;
          others.push(other);
        }
      }
    };
    shut();
    // What comes later too: a narrow window that becomes the whole screen
    // gets the other navigation.
    const arrivals = new MutationObserver(shut);
    for (const parent of around) arrivals.observe(parent, { childList: true });
    const { overflow } = document.documentElement.style;
    document.documentElement.style.overflow = "hidden";

    const onChange = () => {
      // Escape in the browser's own full screen never reaches the page.
      if (!document.fullscreenElement) leave();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      const at = event.target as Element;
      // What is open above the area closes first, by itself.
      if (at !== document.body && !area.current?.contains(at)) return;
      if (at.closest('[aria-expanded="true"]')) return;
      event.stopPropagation();
      leave();
    };
    document.addEventListener("fullscreenchange", onChange);
    document.addEventListener("keydown", onKeyDown, { capture: true });
    return () => {
      wanted.current = false;
      arrivals.disconnect();
      document.removeEventListener("fullscreenchange", onChange);
      document.removeEventListener("keydown", onKeyDown, { capture: true });
      document.documentElement.style.overflow = overflow;
      for (const other of others) other.inert = false;
      if (document.fullscreenElement) {
        void document.exitFullscreen().catch(() => undefined);
      }
    };
  }, [on, area, leave]);

  return {
    on,
    toggle,
    guard: (edge) => ({
      tabIndex: 0,
      "aria-hidden": true,
      "data-guard": true,
      onFocus: () => {
        if (!area.current) return;
        stopsIn(area.current)
          .at(edge === "start" ? -1 : 0)
          ?.focus();
      },
    }),
  };
}
