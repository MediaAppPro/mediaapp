import * as React from "react";

/**
 * Marks its children as entering the page. The entrance utilities
 * (`enter-rise`, `enter-pop`, `enter-draw`) animate only inside it and only
 * until the first run has finished, so the motion plays once when the page
 * opens and not again when data refreshes or rows are added.
 */
function Entrance({ ...props }: React.ComponentProps<"div">) {
  const ref = React.useRef<HTMLDivElement>(null);
  const [entering, setEntering] = React.useState(true);

  React.useEffect(() => {
    const element = ref.current;
    if (!element || typeof element.getAnimations !== "function") {
      setEntering(false);
      return;
    }
    let current = true;
    // Looping animations, such as the "now" marker's ping, never finish and
    // are not part of the entrance.
    const running = element
      .getAnimations({ subtree: true })
      .filter(
        (animation) =>
          animation.effect?.getComputedTiming().endTime !== Infinity,
      );
    void Promise.allSettled(
      running.map((animation) => animation.finished),
    ).then(() => {
      if (current) setEntering(false);
    });
    return () => {
      current = false;
    };
  }, []);

  return (
    <div
      ref={ref}
      data-slot="entrance"
      data-entering={entering ? "" : undefined}
      {...props}
    />
  );
}

export { Entrance };
