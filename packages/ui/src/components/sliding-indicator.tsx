import * as React from "react";
import { cn } from "cn";

/** The active item of a track, whatever kind of control it is. */
const ACTIVE =
  '[aria-selected="true"], [aria-checked="true"], [aria-current="page"]';

interface Box {
  /** Distance from the track's start edge, so the same in both directions. */
  start: number;
  top: number;
  width: number;
  height: number;
  rtl: boolean;
}

function sameBox(a: Box | null, b: Box | null): boolean {
  if (a === null || b === null) return a === b;
  return (
    a.start === b.start &&
    a.top === b.top &&
    a.width === b.width &&
    a.height === b.height &&
    a.rtl === b.rtl
  );
}

/** Where the active item is inside the track. Transforms do not count. */
function measure(track: HTMLElement, selector: string): Box | null {
  const active = track.querySelector<HTMLElement>(selector);
  if (!active) return null;
  let left = 0;
  let top = 0;
  let element: HTMLElement | null = active;
  while (element && element !== track) {
    left += element.offsetLeft;
    top += element.offsetTop;
    element = element.offsetParent as HTMLElement | null;
  }
  // The track is not positioned, so the offsets are not relative to it.
  if (element !== track) return null;
  const rtl = getComputedStyle(track).direction === "rtl";
  const width = active.offsetWidth;
  return {
    start: rtl ? track.clientWidth - left - width : left,
    top,
    width,
    height: active.offsetHeight,
    rtl,
  };
}

/**
 * The one element that slides to the active item of a track and takes its
 * size: tabs, segmented controls and the icon rail all use it. Put it inside
 * a positioned (`relative isolate`) track, next to the items. It finds the
 * active item by its ARIA state and measures it, so any number of items, any
 * label length, both orientations and both directions work, and it follows
 * when a label, the font or the track changes size.
 */
function SlidingIndicator({
  className,
  style,
  selector = ACTIVE,
  ...props
}: React.ComponentProps<"span"> & {
  /** Matches the active item inside the track. */
  selector?: string;
}) {
  const ref = React.useRef<HTMLSpanElement>(null);
  const [box, setBox] = React.useState<Box | null>(null);
  // The first position is taken without motion; later ones glide.
  const [placed, setPlaced] = React.useState(false);

  React.useLayoutEffect(() => {
    const indicator = ref.current;
    const track = indicator?.parentElement;
    if (!indicator || !track) return;

    const update = () => {
      const next = measure(track, selector);
      setBox((previous) => (sameBox(previous, next) ? previous : next));
    };
    update();

    const resize = new ResizeObserver(update);
    const watch = () => {
      resize.disconnect();
      resize.observe(track);
      for (const item of track.querySelectorAll("*")) {
        if (item !== indicator) resize.observe(item);
      }
    };
    watch();

    const mutation = new MutationObserver((records) => {
      const own = (record: MutationRecord) => record.target === indicator;
      if (records.every(own)) return;
      if (records.some((record) => record.type === "childList")) watch();
      update();
    });
    mutation.observe(track, {
      attributes: true,
      childList: true,
      subtree: true,
    });

    return () => {
      resize.disconnect();
      mutation.disconnect();
    };
  }, [selector]);

  const found = box !== null;
  React.useEffect(() => {
    if (!found) {
      setPlaced(false);
      return;
    }
    const frame = requestAnimationFrame(() => setPlaced(true));
    return () => cancelAnimationFrame(frame);
  }, [found]);

  return (
    <span
      ref={ref}
      aria-hidden="true"
      data-slot="sliding-indicator"
      data-placed={placed ? "" : undefined}
      className={cn(
        "pointer-events-none absolute inset-bs-0 start-0 -z-1 ease-spring data-placed:transition-[translate,inline-size,block-size] data-placed:duration-glide",
        !found && "hidden",
        className,
      )}
      style={{
        ...(box
          ? {
              translate: `${box.rtl ? -box.start : box.start}px ${box.top}px`,
              inlineSize: box.width,
              blockSize: box.height,
            }
          : {}),
        ...style,
      }}
      {...props}
    />
  );
}

export { SlidingIndicator };
