import * as React from "react";

/** What was on the page when it changed, and where. */
interface Before {
  frame: HTMLElement;
  copies: HTMLElement[];
}

/** An element's place inside `frame`. Transforms do not count. */
function placeIn(frame: HTMLElement, element: HTMLElement) {
  let left = 0;
  let top = 0;
  let at: HTMLElement | null = element;
  while (at && at !== frame) {
    left += at.offsetLeft;
    top += at.offsetTop;
    at = at.offsetParent as HTMLElement | null;
  }
  return { left, top };
}

/**
 * The elements that have a box: the children, and in place of one without a
 * box of its own, such as a `CrossFade` inside this one, its children.
 */
function boxesOf(parent: Element): HTMLElement[] {
  return [...parent.children].flatMap((child) => {
    if (!(child instanceof HTMLElement)) return [];
    if (getComputedStyle(child).display === "contents") return boxesOf(child);
    return child.offsetParent ? [child] : [];
  });
}

/** A copy that only looks like the element: nothing refers to it. */
function pictureOf(frame: HTMLElement, element: HTMLElement): HTMLElement {
  const copy = element.cloneNode(true) as HTMLElement;
  for (const node of [copy, ...copy.querySelectorAll("*")]) {
    // A radio's name would take the choice from the one still in use.
    for (const name of ["id", "name", "autofocus", "autoplay"]) {
      node.removeAttribute(name);
    }
  }
  const { left, top } = placeIn(frame, element);
  Object.assign(copy.style, {
    position: "absolute",
    margin: "0",
    left: `${left}px`,
    top: `${top}px`,
    width: `${element.offsetWidth}px`,
    height: `${element.offsetHeight}px`,
  });
  return copy;
}

/**
 * Fades from one content to the next, in place. The new content is on the
 * page, and can be used, from the first moment: what fades out is a picture
 * of the old one, over it, that takes no pointer, no focus and no place in
 * the accessibility tree. Nothing moves, and nobody who asks for less
 * motion sees any of it.
 *
 * It adds no box of its own: its children lie in the parent's layout. The
 * parent, or one around it, must be positioned (`relative`).
 */
class CrossFade extends React.Component<{
  /** Says which content it is: the fade runs when it changes. */
  on: string;
  className?: string;
  children?: React.ReactNode;
}> {
  private readonly box = React.createRef<HTMLDivElement>();
  private stop: (() => void) | null = null;

  override getSnapshotBeforeUpdate(
    previous: Readonly<{ on: string }>,
  ): Before | null {
    const box = this.box.current;
    if (previous.on === this.props.on || !box) return null;
    // One that is still fading gives way to this one.
    this.stop?.();
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return null;
    const children = boxesOf(box);
    const frame = children[0]?.offsetParent;
    if (!(frame instanceof HTMLElement)) return null;
    return {
      frame,
      copies: children.map((child) => pictureOf(frame, child)),
    };
  }

  override componentDidUpdate(
    _props: unknown,
    _state: unknown,
    before: Before | null,
  ) {
    const box = this.box.current;
    if (!before || !box) return;
    const theme = getComputedStyle(box);
    const timing = {
      duration: parseFloat(
        theme.getPropertyValue("--transition-duration-fast"),
      ),
      easing: theme.getPropertyValue("--ease-out").trim() || "ease-out",
    };
    // "150ms" as written, ".15s" once the build has shortened it.
    if (!theme.getPropertyValue("--transition-duration-fast").includes("ms")) {
      timing.duration *= 1000;
    }
    if (!(timing.duration > 0)) return;

    const fades = boxesOf(box).map((child) =>
      child.animate({ opacity: [0, 1] }, timing),
    );
    const picture = document.createElement("div");
    picture.dataset["slot"] = "cross-fade-picture";
    picture.inert = true;
    picture.setAttribute("aria-hidden", "true");
    picture.className =
      "pointer-events-none absolute inset-0 overflow-clip rounded-[inherit]";
    picture.append(...before.copies);
    before.frame.append(picture);
    const out = picture.animate(
      { opacity: [1, 0] },
      { ...timing, fill: "forwards" },
    );
    const stop = () => {
      if (this.stop === stop) this.stop = null;
      picture.remove();
      for (const fade of fades) fade.cancel();
      out.cancel();
    };
    this.stop = stop;
    out.onfinish = stop;
  }

  override componentWillUnmount() {
    this.stop?.();
  }

  override render() {
    return (
      <div
        ref={this.box}
        data-slot="cross-fade"
        className={["contents", this.props.className].filter(Boolean).join(" ")}
      >
        {this.props.children}
      </div>
    );
  }
}

export { CrossFade };
