// The panels modules add to the item page (`itemPanels`, module contract,
// section 11). Only enabled modules' panels are placed, so a disabled
// module's panel is not shown and its code is never requested. Each panel
// loads on its own: a slow or failing one does not hold up the page.
import type { Bootstrap } from "@mediaapp/shared";
import type { ItemPanelProps, WebModule } from "@mediaapp/ui";
import {
  Component,
  type ComponentType,
  type LazyExoticComponent,
  type ReactNode,
  Suspense,
  lazy,
} from "react";
import { useTranslation } from "react-i18next";

/** A panel the item page places, from an enabled module. */
export interface ItemPanelSlot {
  moduleId: string;
  key: string;
  Panel: LazyExoticComponent<ComponentType<ItemPanelProps>>;
}

/**
 * The item page's panels for a user: those of enabled modules, in
 * installation order, without those whose permission the user lacks. Each
 * is lazy, so nothing is downloaded until an item page is drawn.
 */
export function itemPanelsFor(
  modules: readonly WebModule[],
  bootstrap: Pick<Bootstrap, "modules" | "permissions">,
): ItemPanelSlot[] {
  const enabled = new Set(bootstrap.modules);
  const granted = new Set(bootstrap.permissions);
  return modules
    .filter((module) => enabled.has(module.id))
    .flatMap((module) =>
      (module.itemPanels ?? [])
        .filter(
          (panel) =>
            panel.permission === undefined || granted.has(panel.permission),
        )
        .map((panel) => ({
          moduleId: module.id,
          key: panel.key,
          Panel: lazy(panel.load),
        })),
    );
}

/** Keeps a panel, or another part of a page, that fails to itself. */
export class PanelBoundary extends Component<
  { fallback: ReactNode; children: ReactNode },
  { failed: boolean }
> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

/** One section per panel, titled by its module, in the page's order. */
export function ItemPanels(props: {
  panels: readonly ItemPanelSlot[];
  itemId: string;
}) {
  const { t } = useTranslation();
  return props.panels.map(({ moduleId, key, Panel }) => (
    <section
      key={`${key}:${props.itemId}`}
      data-panel={key}
      aria-label={t(key, { ns: moduleId })}
      className="flex flex-col gap-3"
    >
      <h2 className="text-base font-semibold">{t(key, { ns: moduleId })}</h2>
      <PanelBoundary
        fallback={
          <p role="alert" className="text-sm text-muted-foreground">
            {t("app.items.panel.failed")}
          </p>
        }
      >
        <Suspense
          fallback={
            <p role="status" className="text-sm text-muted-foreground">
              {t("app.loading")}
            </p>
          }
        >
          <Panel itemId={props.itemId} />
        </Suspense>
      </PanelBoundary>
    </section>
  ));
}
