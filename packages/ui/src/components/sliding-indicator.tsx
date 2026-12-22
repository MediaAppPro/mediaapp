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

/** Where an item is inside the track. Transforms do not count. */
function measure(track: HTMLElement, active: HTMLElement | null): Box | null {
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

/** The place and size of an indicator over the box it marks. */
function boxStyle(box: Box): React.CSSProperties {
  return {
    translate: `${box.rtl ? -box.start : box.start}px ${box.top}px`,
    inlineSize: box.width,
    blockSize: box.height,
  };
}

/** Whether a node of a track is one of its indicators, not an item. */
function isIndicator(node: Node): boolean {
  return node instanceof HTMLElement && "indicator" in node.dataset;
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
      const next = measure(track, track.querySelector<HTMLElement>(selector));
      setBox((previous) => (sameBox(previous, next) ? previous : next));
    };
    update();

    const resize = new ResizeObserver(update);
    const watch = () => {
      resize.disconnect();
      resize.observe(track);
      for (const item of track.querySelectorAll("*")) {
        if (!isIndicator(item)) resize.observe(item);
      }
    };
    watch();

    const mutation = new MutationObserver((records) => {
      if (records.every((record) => isIndicator(record.target))) return;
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
      data-indicator=""
      data-placed={placed ? "" : undefined}
      className={cn(
        "pointer-events-none absolute inset-bs-0 start-0 -z-1 ease-spring data-placed:transition-[translate,inline-size,block-size] data-placed:duration-glide",
        !found && "hidden",
        className,
      )}
      style={{
        ...(box ? boxStyle(box) : {}),
        ...style,
      }}
      {...props}
    />
  );
}

/** The items of a track that a pointer can choose. */
const ITEM =
  '[role="tab"], [role="radio"], [role="menuitemradio"], a[href], button';

/**
 * The lighter background under the pointer. It appears where the pointer
 * enters the track, follows it from item to item, and fades when the
 * pointer leaves. Put it in the track before the `SlidingIndicator`, which
 * then lies over it on the active item. A finger does not hover.
 */
function HoverIndicator({ className, ...props }: React.ComponentProps<"span">) {
  const ref = React.useRef<HTMLSpanElement>(null);
  const [{ box, shown, follows }, setHover] = React.useState<{
    box: Box | null;
    shown: boolean;
    /** It was there already, so it moves instead of appearing. */
    follows: boolean;
  }>({ box: null, shown: false, follows: false });

  React.useEffect(() => {
    const track = ref.current?.parentElement;
    if (!track) return;
    const hide = () =>
      setHover((hover) =>
        hover.shown ? { ...hover, shown: false, follows: false } : hover,
      );
    const over = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      const item = (event.target as Element).closest<HTMLElement>(ITEM);
      // Between two items it stays where it is.
      if (!item || !track.contains(item)) return;
      if (item.matches(':disabled, [aria-disabled="true"], [data-disabled]')) {
        hide();
        return;
      }
      const next = measure(track, item);
      if (!next) return;
      setHover((hover) =>
        hover.shown && sameBox(hover.box, next)
          ? hover
          : { box: next, shown: true, follows: hover.shown },
      );
    };
    track.addEventListener("pointerover", over);
    track.addEventListener("pointerleave", hide);
    return () => {
      track.removeEventListener("pointerover", over);
      track.removeEventListener("pointerleave", hide);
    };
  }, []);

  return (
    <span
      ref={ref}
      aria-hidden="true"
      data-slot="hover-indicator"
      data-indicator=""
      data-shown={shown ? "" : undefined}
      data-follows={follows ? "" : undefined}
      className={cn(
        "pointer-events-none absolute -z-1 rounded-full opacity-0 transition-opacity duration-fast ease-out data-follows:transition-[inset,inline-size,block-size,opacity] data-shown:opacity-100",
        className,
      )}
      // From the start edge, not with a translation: choosing a language
      // under the pointer turns the track around.
      style={
        box
          ? {
              insetInlineStart: box.start,
              insetBlockStart: box.top,
              inlineSize: box.width,
              blockSize: box.height,
            }
          : undefined
      }
      {...props}
    />
  );
}

export { HoverIndicator, SlidingIndicator };
