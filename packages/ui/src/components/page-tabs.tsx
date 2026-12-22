import * as React from "react";
import { cn } from "cn";
import { ChevronRightIcon } from "lucide-react";

import { HoverIndicator, SlidingIndicator } from "./sliding-indicator.tsx";

/** The look of a link in `PageTabs`. */
const pageTab =
  "relative inline-flex min-block-11 max-inline-72 shrink-0 cursor-pointer items-center justify-center rounded-full px-4 text-sm font-medium whitespace-nowrap text-muted-foreground transition-colors duration-base ease-out select-none hover:text-foreground aria-[current=page]:text-foreground max-lg:flex-auto";

const CURRENT = '[aria-current="page"]';

/** The room kept beside the current tab, so that it is clear of the fade. */
const MARGIN = 64;

/** Which ends of the row have more to show. */
function hiddenEnds(row: HTMLElement): { start: boolean; end: boolean } {
  // Below zero when the text runs from right to left.
  const from = Math.abs(row.scrollLeft);
  return {
    start: from > 1,
    end: from + row.clientWidth < row.scrollWidth - 1,
  };
}

/** Scrolls the row, and nothing around it, until the current tab shows. */
function showCurrent(row: HTMLElement, behavior: ScrollBehavior) {
  const tab = row.querySelector(CURRENT)?.getBoundingClientRect();
  if (!tab) return;
  const view = row.getBoundingClientRect();
  if (tab.left >= view.left + MARGIN && tab.right <= view.right - MARGIN) {
    return;
  }
  row.scrollBy({
    left: tab.left + tab.width / 2 - (view.left + view.width / 2),
    behavior,
  });
}

/** A button over a faded end, for a mouse. A keyboard moves by the links. */
function ScrollButton(props: {
  end: boolean;
  shown: boolean;
  onPress: () => void;
}) {
  return (
    <button
      type="button"
      aria-hidden="true"
      tabIndex={-1}
      data-slot="page-tabs-more"
      // It never takes the focus, which nothing announces here.
      onMouseDown={(event) => event.preventDefault()}
      onClick={props.onPress}
      className={cn(
        "absolute inset-bs-1/2 flex block-9 inline-9 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full bg-card text-foreground shadow-thumb inset-shadow-rim transition-opacity duration-fast ease-out hover:bg-block pointer-coarse:hidden [&_svg]:block-4.5 [&_svg]:inline-4.5",
        props.end ? "end-0" : "start-0",
        !props.shown && "pointer-events-none opacity-0",
      )}
    >
      <ChevronRightIcon
        className={props.end ? "rtl:-scale-x-100" : "ltr:-scale-x-100"}
      />
    </button>
  );
}

/**
 * The way between the pages of one part of the app: links with the look
 * `pageTab`, the current one marked by `aria-current="page"`. It moves as
 * tabs do, so keep it mounted while its pages change.
 *
 * It is always one line. When the links do not fit, the line scrolls: it is
 * faded at each end that has more, a button there scrolls it for a mouse,
 * and the current link is brought into view.
 */
function PageTabs({
  className,
  children,
  ...props
}: React.ComponentProps<"nav">) {
  const ref = React.useRef<HTMLDivElement>(null);
  const [more, setMore] = React.useState({ start: false, end: false });

  React.useLayoutEffect(() => {
    const row = ref.current;
    const track = row?.firstElementChild;
    if (!row || !track) return;
    const update = () => {
      const next = hiddenEnds(row);
      setMore((ends) =>
        ends.start === next.start && ends.end === next.end ? ends : next,
      );
    };
    showCurrent(row, "instant");
    update();
    const resize = new ResizeObserver(() => {
      showCurrent(row, "instant");
      update();
    });
    resize.observe(row);
    resize.observe(track);
    // Another page is current.
    const mutation = new MutationObserver(() => showCurrent(row, "auto"));
    mutation.observe(track, {
      attributes: true,
      attributeFilter: ["aria-current"],
      subtree: true,
    });
    row.addEventListener("scroll", update, { passive: true });
    return () => {
      resize.disconnect();
      mutation.disconnect();
      row.removeEventListener("scroll", update);
    };
  }, []);

  const scroll = (towardsEnd: boolean) => {
    const row = ref.current;
    if (!row) return;
    const rtl = getComputedStyle(row).direction === "rtl";
    row.scrollBy({
      left: row.clientWidth * 0.75 * (towardsEnd === rtl ? -1 : 1),
      behavior: "auto",
    });
  };

  return (
    <nav
      data-slot="page-tabs"
      className={cn("relative min-inline-0 shrink-0", className)}
      {...props}
    >
      {/* The padding keeps the focus outline, which the scrolling cuts. */}
      <div
        ref={ref}
        data-more-start={more.start ? "" : undefined}
        data-more-end={more.end ? "" : undefined}
        className="-m-1 fade-ends scroll-px-16 overflow-x-auto overscroll-x-contain scroll-smooth p-1 [scrollbar-width:none]"
      >
        <div className="relative isolate flex min-inline-full gap-1 rounded-full inline-max max-lg:gap-0 max-lg:bg-muted max-lg:p-1">
          {children}
          <HoverIndicator className="bg-tint max-lg:bg-card/50" />
          <SlidingIndicator className="rounded-full bg-block max-lg:bg-card max-lg:shadow-thumb max-lg:inset-shadow-rim" />
        </div>
      </div>
      <ScrollButton
        end={false}
        shown={more.start}
        onPress={() => scroll(false)}
      />
      <ScrollButton end shown={more.end} onPress={() => scroll(true)} />
    </nav>
  );
}

export { PageTabs, pageTab };
