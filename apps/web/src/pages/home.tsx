import {
  EmptyState,
  IconChip,
  Item,
  ItemContent,
  ItemGroup,
  ItemTitle,
  PageHeader,
  buttonVariants,
} from "@mediaapp/ui";
import { Link, getRouteApi, useRouteContext } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { isAdmin } from "../module-admin.ts";

const route = getRouteApi("/");

/**
 * The first page: what this person can open, the same entries as the rail
 * with their names written out. With nothing to open it names the primary
 * owner, who can change that, and leads the primary owner to the modules: to
 * turn them on, or, when some are on and offer them nothing, to the others.
 * A member
 * in no workspace is told that first, since a module's pages are in one.
 */
export function Home() {
  const { t } = useTranslation();
  const { navigation, role, primaryOwner, modulesOn, workspace } =
    useRouteContext({ from: "__root__" });
  const { primaryOwnerName } = route.useLoaderData();
  let content;
  if (!workspace && !isAdmin(role)) {
    content = (
      <EmptyState
        title={t("app.no_workspace.heading")}
        description={t("app.no_workspace.description")}
      />
    );
  } else if (navigation.length > 0) {
    content = (
      <ItemGroup>
        {navigation.map((item) => {
          const label = t(item.key, { ns: item.moduleId });
          return (
            <Item
              key={item.key}
              // Module paths are not in the route types (see router.tsx).
              render={<Link to={item.path as never} />}
            >
              <IconChip>
                {item.icon ? (
                  <item.icon aria-hidden="true" />
                ) : (
                  // No icon in the manifest: the label's first letter.
                  <span aria-hidden="true">{Array.from(label)[0]}</span>
                )}
              </IconChip>
              <ItemContent>
                <ItemTitle>{label}</ItemTitle>
              </ItemContent>
            </Item>
          );
        })}
      </ItemGroup>
    );
  } else if (primaryOwner) {
    content = (
      <EmptyState
        title={t("app.home.empty.title")}
        description={t(
          modulesOn ? "app.home.empty.admin.on" : "app.home.empty.admin",
        )}
      >
        {/* A link that looks like a button: it leads to another page. */}
        <Link to="/settings/modules" className={buttonVariants()}>
          {t("app.home.empty.open")}
        </Link>
      </EmptyState>
    );
  } else {
    content = (
      <EmptyState
        title={t("app.home.empty.title")}
        description={
          primaryOwnerName === undefined
            ? t("app.home.empty.other.unnamed")
            : t("app.home.empty.other", {
                // Isolated: a name in one script in a sentence in another.
                name: `\u2068${primaryOwnerName}\u2069`,
              })
        }
      />
    );
  }
  return (
    <>
      <PageHeader title={t("app.home.title")} />
      {content}
    </>
  );
}

/** Shown for an address that leads nowhere, with the way back. */
export function NotFound() {
  const { t } = useTranslation();
  return (
    <>
      <PageHeader
        title={t("app.not_found.title")}
        description={t("app.not_found")}
      />
      <div>
        <Link to="/" className={buttonVariants({ variant: "secondary" })}>
          {t("app.not_found.home")}
        </Link>
      </div>
    </>
  );
}
