import {
  INVITATION_DAYS,
  type InvitationDelivery,
  type InvitationRenewal,
  type Role,
  accountRoutes,
} from "@mediaapp/shared";
import {
  Badge,
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuGroup,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  FieldGroup,
  Input,
  Item,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
  PageHeader,
  SegmentedControl,
  SegmentedControlItem,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  formatDay,
  useLocale,
  useSmallScreen,
} from "@mediaapp/ui";
import { useForm } from "@tanstack/react-form";
import {
  type ErrorComponentProps,
  getRouteApi,
  useRouter,
} from "@tanstack/react-router";
import {
  CheckIcon,
  ChevronDownIcon,
  CopyIcon,
  EllipsisIcon,
  LinkIcon,
  SendIcon,
  UserPlusIcon,
} from "lucide-react";
import {
  type ReactNode,
  type Ref,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { type Api, ApiError } from "../api.ts";
import { checkForm, errorMessage } from "../explain.ts";
import { Choice, NONE } from "../items/choice.tsx";
import {
  type InvitationInput,
  type InvitationPlaces,
  type Invitations,
  type Member,
  type NewInvitation,
  type PendingInvitation,
  type Viewer,
  changeMemberRole,
  deliveryOf,
  emailsUnderWay,
  firstInvitedRole,
  fullLink,
  invitationRequest,
  inviteMember,
  listInvitations,
  mayPassPrimaryOwner,
  mayRemove,
  nextRead,
  passPrimaryOwner,
  removeMember,
  renewInvitation,
  reversible,
  revokeInvitation,
  rolesToGive,
  rolesToInvite,
} from "../member-admin.ts";
import { isAdmin } from "../module-admin.ts";
import { SessionRefresh } from "../refresh.ts";
import { roleName, workspaceName } from "../workspace-admin.ts";
import { Failure } from "./entry.tsx";
import { SettingsHeader } from "./settings-nav.tsx";
import { Failed, Loading } from "./states.tsx";
import { TextField, focusFirstRefused } from "./text-field.tsx";

const route = getRouteApi("/settings/members");

function Header(props: { children?: ReactNode }) {
  const { t } = useTranslation();
  return (
    <SettingsHeader
      actions={props.children}
      header={(actions) => (
        <PageHeader
          title={t("app.members.title")}
          description={t("app.members.description")}
        >
          {actions}
        </PageHeader>
      )}
    />
  );
}

/**
 * An invitation that was made: for whom, the link if there is one, whether
 * it was emailed, and whether it replaced an earlier one (Copy link).
 */
export interface MadeInvitation extends NewInvitation {
  email: string;
  replaced?: true;
}

/** Where an invitation's email stands, as a tag; "not delivered" stands out. */
export function DeliveryBadge(props: { delivery: InvitationDelivery }) {
  const { t } = useTranslation();
  return (
    <Badge
      className={props.delivery === "failed" ? "text-destructive" : undefined}
    >
      {t(`app.members.delivery.${props.delivery}`)}
    </Badge>
  );
}

/**
 * What is shown once an invitation is made: when it was emailed, where the
 * email stands, with Resend, which replaces the invitation; and the link,
 * which the server gives only this once, with a button that copies it.
 */
export function InvitationMade(props: {
  invitation: MadeInvitation;
  /** Where its email stands, while it is emailed. */
  delivery: InvitationDelivery;
  /** Whether the installation sends email. */
  emailing: boolean;
  /** The app's own address, which the link starts with. */
  origin: string;
  /** Puts text on the clipboard. Rejects where the browser refuses. */
  copy: (text: string) => Promise<void>;
  /** Resend or Copy link instead; rejects with what the server answered. */
  onRenew?: (by: InvitationRenewal) => Promise<void>;
}) {
  const { t } = useTranslation();
  const field = useRef<HTMLInputElement>(null);
  const label = useId();
  const statusLabel = useId();
  const [copied, setCopied] = useState<"yes" | "refused" | null>(null);
  const [renewing, setRenewing] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);
  const { link, emailed, replaced } = props.invitation;
  // Kept apart from the sentence around it, which may run right to left.
  const email = `\u2068${props.invitation.email}\u2069`;
  const address = link === undefined ? "" : fullLink(link, props.origin);

  const copy = () => {
    props.copy(address).then(
      () => setCopied("yes"),
      () => {
        // The link is selected, so that it can be copied by hand.
        setCopied("refused");
        field.current?.select();
      },
    );
  };

  const renew = (by: InvitationRenewal) => {
    if (!props.onRenew) return;
    setFailure(null);
    setRenewing(true);
    props
      .onRenew(by)
      .catch((error: unknown) => setFailure(error))
      .finally(() => setRenewing(false));
  };

  const sent = emailed === true || link === undefined;
  const description = sent
    ? link === undefined
      ? t("app.members.invite.sent", { email })
      : t("app.members.invite.sent.link", { email, count: INVITATION_DAYS })
    : replaced
      ? t("app.members.invite.link.replaced", { count: INVITATION_DAYS })
      : props.emailing
        ? t("app.members.invite.link.plain", { count: INVITATION_DAYS })
        : t("app.members.invite.link", { count: INVITATION_DAYS });

  return (
    <>
      <DialogHeader>
        <DialogTitle>
          {sent
            ? t("app.members.invite.sent.title")
            : t("app.members.invite.link.title", { email })}
        </DialogTitle>
        <DialogDescription>{description}</DialogDescription>
      </DialogHeader>
      {failure ? <Failure>{errorMessage(t, failure)}</Failure> : null}
      {emailed === true ? (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2 ps-4">
            <span id={statusLabel} className="text-sm font-medium">
              {t("app.members.delivery")}
            </span>
            <span role="status" aria-labelledby={statusLabel}>
              <DeliveryBadge delivery={props.delivery} />
            </span>
          </div>
          {props.delivery === "failed" ? (
            <p className="ps-4 text-sm text-muted-foreground">
              {t("app.members.delivery.failed.help")}
            </p>
          ) : null}
          {props.onRenew ? (
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="secondary"
                disabled={renewing}
                onClick={() => renew("email")}
              >
                <SendIcon aria-hidden="true" />
                {t("app.members.invitations.resend")}
              </Button>
              {/* Without a link to show, a new one is had in its place. */}
              {link === undefined ? (
                <Button
                  type="button"
                  variant="secondary"
                  disabled={renewing}
                  onClick={() => renew("link")}
                >
                  <LinkIcon aria-hidden="true" />
                  {t("app.members.invite.copy_instead")}
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
      {link === undefined ? null : (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Input
              ref={field}
              readOnly
              dir="ltr"
              aria-label={t("app.members.invite.link.label")}
              aria-describedby={label}
              value={address}
              className="min-inline-0 flex-1"
              onFocus={(event) => event.currentTarget.select()}
            />
            <Button type="button" variant="secondary" onClick={copy}>
              {copied === "yes" ? (
                <CheckIcon aria-hidden="true" />
              ) : (
                <CopyIcon aria-hidden="true" />
              )}
              {t("app.members.invite.copy")}
            </Button>
          </div>
          <p
            id={label}
            role="status"
            className="min-block-5 ps-4 text-sm text-muted-foreground"
          >
            {copied === "yes" ? t("app.members.invite.copied") : null}
            {copied === "refused" ? t("app.members.invite.copy_failed") : null}
          </p>
        </div>
      )}
      <DialogFooter>
        <DialogClose disabled={renewing} render={<Button />}>
          {t("app.members.invite.done")}
        </DialogClose>
      </DialogFooter>
    </>
  );
}

/**
 * The invitation form: an email address and one of the roles on offer and,
 * with several open workspaces, optionally a workspace and a role there.
 */
export function InvitationForm(props: {
  roles: readonly Role[];
  /** Whether the installation sends email; if not, the form says so. */
  emailing: boolean;
  /** The workspaces and roles on offer; absent with one open workspace. */
  places?: InvitationPlaces;
  onInvite: (input: InvitationInput) => Promise<NewInvitation>;
  onMade: (invitation: MadeInvitation) => void;
}) {
  const { t } = useTranslation();
  const [failure, setFailure] = useState<unknown>(null);
  const element = useRef<HTMLFormElement>(null);
  const roleLabel = useId();
  const roleHelp = useId();
  const placeHelp = useId();
  const form = useForm({
    defaultValues: {
      email: "",
      role: "member" as Role,
      workspaceId: NONE,
      workspaceRoleId: NONE,
    },
    validators: {
      // The same schema the request is checked against.
      onSubmit: ({ value }) =>
        checkForm(
          accountRoutes.createInvitation.schema.body,
          invitationRequest(value),
        ),
    },
    onSubmitInvalid: ({ formApi }) =>
      focusFirstRefused(element.current, formApi, ["email"]),
    onSubmit: async ({ value }) => {
      setFailure(null);
      try {
        const { email } = invitationRequest(value);
        props.onMade({ email, ...(await props.onInvite(value)) });
      } catch (error) {
        setFailure(error);
      }
    },
  });

  return (
    <form
      ref={element}
      noValidate
      className="flex min-inline-0 flex-col gap-6"
      onSubmit={(event) => {
        event.preventDefault();
        void form.handleSubmit();
      }}
    >
      <DialogHeader>
        <DialogTitle>{t("app.members.invite.title")}</DialogTitle>
        <DialogDescription>
          {t("app.members.invite.description")}
        </DialogDescription>
      </DialogHeader>
      {props.emailing ? null : (
        <p
          role="note"
          className="rounded-2xl bg-well px-4 py-3 text-sm text-muted-foreground"
        >
          {t("app.members.invite.no_email")}
        </p>
      )}
      {failure ? <Failure>{errorMessage(t, failure)}</Failure> : null}
      <FieldGroup>
        <form.Field name="email">
          {(field) => (
            <TextField
              field={field}
              label={t("app.members.invite.email")}
              type="email"
              dir="ltr"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              autoFocus
            />
          )}
        </form.Field>
        <form.Field name="role">
          {(field) => (
            <div className="flex flex-col gap-2">
              <span id={roleLabel} className="ps-4 text-sm font-medium">
                {t("app.members.invite.role")}
              </span>
              <SegmentedControl
                aria-labelledby={roleLabel}
                aria-describedby={roleHelp}
                value={field.state.value}
                onValueChange={(value) => field.handleChange(value as Role)}
              >
                {props.roles.map((option) => (
                  <SegmentedControlItem key={option} value={option}>
                    {t(`app.role.${option}`)}
                  </SegmentedControlItem>
                ))}
              </SegmentedControl>
              <p id={roleHelp} className="ps-4 text-sm text-muted-foreground">
                {t(`app.members.role.${field.state.value}`)}
              </p>
            </div>
          )}
        </form.Field>
        {props.places ? (
          <form.Subscribe
            selector={(state) =>
              [state.values.workspaceId, state.values.workspaceRoleId] as const
            }
          >
            {([workspaceId, roleId]) =>
              props.places ? (
                <InvitationPlace
                  places={props.places}
                  workspaceId={workspaceId}
                  roleId={roleId}
                  helpId={placeHelp}
                  onChange={(workspace, role) => {
                    form.setFieldValue("workspaceId", workspace);
                    form.setFieldValue("workspaceRoleId", role);
                  }}
                />
              ) : null
            }
          </form.Subscribe>
        ) : null}
      </FieldGroup>
      <form.Subscribe selector={(state) => state.isSubmitting}>
        {(submitting) => (
          <DialogFooter>
            {/* Not while it is being sent: the answer has to be shown. */}
            <DialogClose
              disabled={submitting}
              render={<Button type="button" variant="secondary" />}
            >
              {t("app.members.cancel")}
            </DialogClose>
            <Button type="submit" disabled={submitting} aria-busy={submitting}>
              {t(
                submitting
                  ? "app.members.invite.sending"
                  : "app.members.invite.send",
              )}
            </Button>
          </DialogFooter>
        )}
      </form.Subscribe>
    </form>
  );
}

/**
 * The workspace an invitation names, if any, and once one is chosen the
 * role there: both or neither (#105, decision 9).
 */
function InvitationPlace(props: {
  places: InvitationPlaces;
  workspaceId: string;
  roleId: string;
  helpId: string;
  onChange: (workspaceId: string, roleId: string) => void;
}) {
  const { t } = useTranslation();
  const { places, workspaceId, roleId } = props;
  const chosen = places.workspaces.find((one) => one.id === workspaceId);
  return (
    <div
      role="group"
      aria-label={t("app.members.invite.place")}
      aria-describedby={props.helpId}
      className="flex flex-col gap-2"
    >
      <span className="ps-4 text-sm font-medium">
        {t("app.members.invite.place")}
      </span>
      <div className="flex flex-wrap gap-2">
        <Choice
          label={t("app.members.invite.workspace")}
          none={t("app.members.invite.workspace.none")}
          hook="workspace"
          value={workspaceId}
          options={places.workspaces.map((workspace) => ({
            value: workspace.id,
            label: workspaceName(t, workspace),
          }))}
          onChange={(value) =>
            props.onChange(
              value,
              value === NONE
                ? NONE
                : roleId === NONE
                  ? firstInvitedRole(places.roles)
                  : roleId,
            )
          }
        />
        {chosen ? (
          <Choice
            label={t("app.members.invite.workspace_role")}
            value={roleId}
            options={places.roles.map((role) => ({
              value: role.id,
              label: roleName(t, role),
            }))}
            onChange={(value) => props.onChange(workspaceId, value)}
          />
        ) : null}
      </div>
      <p id={props.helpId} className="ps-4 text-sm text-muted-foreground">
        {chosen
          ? t("app.members.invite.workspace.chosen", {
              // Isolated: a name in one script inside a sentence in another.
              workspace: `\u2068${workspaceName(t, chosen)}\u2069`,
            })
          : t("app.members.invite.workspace.help")}
      </p>
    </div>
  );
}

function MemberRow(props: {
  member: Member;
  self: boolean;
  /** The roles that may be given to this member, besides their own. */
  give: readonly Role[];
  removable: boolean;
  /** Whether the viewer may make them the primary owner. */
  passable: boolean;
  busy: boolean;
  /** Each is told the button it came from, where focus returns to. */
  onRole: (role: Role, from: HTMLElement | null) => void;
  onRemove: (from: HTMLElement) => void;
  onPass: (from: HTMLElement) => void;
}) {
  const { t } = useTranslation();
  const locale = useLocale();
  const menu = useRef<HTMLButtonElement>(null);
  const { member, self, give, busy } = props;
  const role = t(`app.role.${member.role}`);
  return (
    <TableRow>
      <TableCell>
        <div className="flex min-inline-0 flex-col gap-0.5">
          <span className="flex flex-wrap items-center gap-2 font-medium">
            <bdi>{member.name}</bdi>
            {self ? <Badge>{t("app.members.you")}</Badge> : null}
            {member.primaryOwner ? (
              <Badge>{t("app.members.primary_owner")}</Badge>
            ) : null}
          </span>
          <bdi className="text-muted-foreground">{member.email}</bdi>
        </div>
      </TableCell>
      <TableCell>
        {give.length === 0 ? (
          role
        ) : (
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  ref={menu}
                  variant="secondary"
                  disabled={busy}
                  aria-label={t("app.members.role.change", {
                    name: member.name,
                    role,
                  })}
                />
              }
            >
              {role}
              <ChevronDownIcon aria-hidden="true" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              <DropdownMenuRadioGroup
                value={member.role}
                onValueChange={(value) => {
                  if (value !== member.role) {
                    props.onRole(value as Role, menu.current);
                  }
                }}
              >
                {[member.role, ...give]
                  .sort((a, b) => ORDER[a] - ORDER[b])
                  .map((option) => (
                    // A role is chosen once: the menu closes with it.
                    <DropdownMenuRadioItem
                      key={option}
                      value={option}
                      closeOnClick
                    >
                      {t(`app.role.${option}`)}
                    </DropdownMenuRadioItem>
                  ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </TableCell>
      <TableCell>{formatDay(locale, new Date(member.joinedAt))}</TableCell>
      <TableCell className="text-end">
        <div className="flex justify-end gap-1">
          {props.passable ? (
            <Button
              variant="ghost"
              disabled={busy}
              aria-label={t("app.members.pass.label", { name: member.name })}
              onClick={(event) => props.onPass(event.currentTarget)}
            >
              {t("app.members.pass")}
            </Button>
          ) : null}
          {props.removable ? (
            <Button
              variant="ghost"
              disabled={busy}
              aria-label={
                self
                  ? t("app.members.leave")
                  : t("app.members.remove.label", { name: member.name })
              }
              onClick={(event) => props.onRemove(event.currentTarget)}
            >
              {t(self ? "app.members.leave" : "app.members.remove")}
            </Button>
          ) : null}
        </div>
      </TableCell>
    </TableRow>
  );
}

/**
 * A member as a row of the list that stands for the table below 1024px:
 * their initial, name and address, their role as a tag, and one button that
 * opens what can be done about them in a sheet.
 */
function MemberItem(props: {
  member: Member;
  self: boolean;
  give: readonly Role[];
  removable: boolean;
  passable: boolean;
  busy: boolean;
  onRole: (role: Role, from: HTMLElement | null) => void;
  onRemove: (from: HTMLElement) => void;
  onPass: (from: HTMLElement) => void;
}) {
  const { t } = useTranslation();
  const menu = useRef<HTMLButtonElement>(null);
  // What was chosen waits until the sheet has gone: a sheet never opens on
  // top of another.
  const chosen = useRef<(() => void) | null>(null);
  const { member, self, give, busy } = props;
  const actionable = give.length > 0 || props.removable || props.passable;
  return (
    <Item role="listitem">
      <span
        aria-hidden="true"
        className="flex block-10 inline-10 shrink-0 items-center justify-center rounded-full bg-well text-base font-semibold inset-shadow-rim"
      >
        {Array.from(member.name)[0]}
      </span>
      <ItemContent>
        {/* A name or an address is cut at its own end, whichever way it is
            written, and starts where the page's lines start. */}
        <ItemTitle className="flex">
          <bdi className="min-inline-0 truncate rtl:text-end">
            {member.name}
          </bdi>
          {self ? (
            <span className="shrink-0 font-normal whitespace-pre text-muted-foreground">
              {" · "}
              {t("app.members.you")}
            </span>
          ) : null}
        </ItemTitle>
        <ItemDescription>
          <bdi className="block truncate rtl:text-end">{member.email}</bdi>
        </ItemDescription>
      </ItemContent>
      <Badge>
        {t(
          member.primaryOwner
            ? "app.members.primary_owner"
            : `app.role.${member.role}`,
        )}
      </Badge>
      {actionable ? (
        <DropdownMenu
          onOpenChangeComplete={(open) => {
            const next = chosen.current;
            chosen.current = null;
            if (!open) next?.();
          }}
        >
          <DropdownMenuTrigger
            render={
              <Button
                ref={menu}
                variant="ghost"
                size="icon"
                disabled={busy}
                aria-label={t("app.members.actions.for", { name: member.name })}
                className="-me-2"
              />
            }
          >
            <EllipsisIcon aria-hidden="true" />
          </DropdownMenuTrigger>
          <DropdownMenuContent
            aria-label={t("app.members.actions.for", { name: member.name })}
          >
            {give.length > 0 ? (
              <DropdownMenuGroup>
                <DropdownMenuLabel>{t("app.members.role")}</DropdownMenuLabel>
                <DropdownMenuRadioGroup
                  value={member.role}
                  onValueChange={(value) => {
                    if (value !== member.role) {
                      chosen.current = () =>
                        props.onRole(value as Role, menu.current);
                    }
                  }}
                >
                  {[member.role, ...give]
                    .sort((a, b) => ORDER[a] - ORDER[b])
                    .map((option) => (
                      <DropdownMenuRadioItem
                        key={option}
                        value={option}
                        closeOnClick
                      >
                        {t(`app.role.${option}`)}
                      </DropdownMenuRadioItem>
                    ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuGroup>
            ) : null}
            {give.length > 0 && (props.removable || props.passable) ? (
              <DropdownMenuSeparator />
            ) : null}
            {props.passable ? (
              <DropdownMenuItem
                onClick={() => {
                  chosen.current = () => {
                    if (menu.current) props.onPass(menu.current);
                  };
                }}
              >
                {t("app.members.pass")}
              </DropdownMenuItem>
            ) : null}
            {props.removable ? (
              <DropdownMenuItem
                variant="destructive"
                onClick={() => {
                  chosen.current = () => {
                    if (menu.current) props.onRemove(menu.current);
                  };
                }}
              >
                {t(self ? "app.members.leave" : "app.members.remove.label", {
                  name: member.name,
                })}
              </DropdownMenuItem>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </Item>
  );
}

/** What can be done about a pending invitation, from its row. */
interface InvitationActions {
  /** Whether Resend is offered: only while the installation sends email. */
  emailing: boolean;
  /** The roles the viewer may invite with: only those are renewed or revoked. */
  roles: readonly Role[];
  busy: boolean;
  onRenew: (
    invitation: PendingInvitation,
    by: InvitationRenewal,
    from: HTMLElement | null,
  ) => void;
  onRevoke: (invitation: PendingInvitation, from: HTMLElement | null) => void;
}

/** A pending invitation as a row of the table. */
function InvitationRow(
  props: InvitationActions & { invitation: PendingInvitation },
) {
  const { t } = useTranslation();
  const locale = useLocale();
  const { invitation, busy } = props;
  return (
    <TableRow>
      <TableCell>
        <bdi className="font-medium">{invitation.email}</bdi>
      </TableCell>
      <TableCell>{t(`app.role.${invitation.role}`)}</TableCell>
      <TableCell>
        <DeliveryBadge delivery={invitation.delivery} />
      </TableCell>
      <TableCell>{formatDay(locale, new Date(invitation.expiresAt))}</TableCell>
      <TableCell className="text-end">
        {props.roles.includes(invitation.role) ? (
          <div className="flex justify-end gap-1">
            {props.emailing ? (
              <Button
                variant="ghost"
                disabled={busy}
                aria-label={t("app.members.invitations.resend.label", {
                  email: invitation.email,
                })}
                onClick={(event) =>
                  props.onRenew(invitation, "email", event.currentTarget)
                }
              >
                {t("app.members.invitations.resend")}
              </Button>
            ) : null}
            <Button
              variant="ghost"
              disabled={busy}
              aria-label={t("app.members.invitations.copy.label", {
                email: invitation.email,
              })}
              onClick={(event) =>
                props.onRenew(invitation, "link", event.currentTarget)
              }
            >
              {t("app.members.invite.copy")}
            </Button>
            <Button
              variant="ghost"
              disabled={busy}
              aria-label={t("app.members.invitations.revoke.label", {
                email: invitation.email,
              })}
              onClick={(event) =>
                props.onRevoke(invitation, event.currentTarget)
              }
            >
              {t("app.members.invitations.revoke")}
            </Button>
          </div>
        ) : null}
      </TableCell>
    </TableRow>
  );
}

/**
 * A pending invitation as a row of the list that stands for the table below
 * 1024px: the address, the role and when it expires, and where its email
 * stands as a tag below them, with one button that opens what can be done
 * about it.
 */
function InvitationItem(
  props: InvitationActions & { invitation: PendingInvitation },
) {
  const { t } = useTranslation();
  const locale = useLocale();
  const menu = useRef<HTMLButtonElement>(null);
  // What was chosen waits until the menu has gone.
  const chosen = useRef<(() => void) | null>(null);
  const { invitation, busy } = props;
  const actions = t("app.members.invitations.actions.for", {
    email: invitation.email,
  });
  return (
    <Item role="listitem">
      <ItemContent>
        <ItemTitle className="flex">
          <bdi className="min-inline-0 truncate rtl:text-end">
            {invitation.email}
          </bdi>
        </ItemTitle>
        <ItemDescription>
          {t("app.members.invitations.summary", {
            role: t(`app.role.${invitation.role}`),
            date: formatDay(locale, new Date(invitation.expiresAt)),
          })}
        </ItemDescription>
        {/* On its own line, so that the address keeps the width. */}
        <span className="flex pbs-1">
          <DeliveryBadge delivery={invitation.delivery} />
        </span>
      </ItemContent>
      {props.roles.includes(invitation.role) ? (
        <DropdownMenu
          onOpenChangeComplete={(open) => {
            const next = chosen.current;
            chosen.current = null;
            if (!open) next?.();
          }}
        >
          <DropdownMenuTrigger
            render={
              <Button
                ref={menu}
                variant="ghost"
                size="icon"
                disabled={busy}
                aria-label={actions}
                className="-me-2"
              />
            }
          >
            <EllipsisIcon aria-hidden="true" />
          </DropdownMenuTrigger>
          <DropdownMenuContent aria-label={actions}>
            {props.emailing ? (
              <DropdownMenuItem
                onClick={() => {
                  chosen.current = () =>
                    props.onRenew(invitation, "email", menu.current);
                }}
              >
                <SendIcon aria-hidden="true" />
                {t("app.members.invitations.resend")}
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuItem
              onClick={() => {
                chosen.current = () =>
                  props.onRenew(invitation, "link", menu.current);
              }}
            >
              <LinkIcon aria-hidden="true" />
              {t("app.members.invite.copy")}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              variant="destructive"
              onClick={() => {
                chosen.current = () => props.onRevoke(invitation, menu.current);
              }}
            >
              {t("app.members.invitations.revoke")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </Item>
  );
}

/**
 * The invitations still pending, under the members: each with where its
 * email stands, Resend (while email is sent) and Copy link, which replace
 * the invitation with a new one, and Revoke.
 */
function PendingInvitations(
  props: InvitationActions & {
    invitations: readonly PendingInvitation[];
    small: boolean;
  },
) {
  const { t } = useTranslation();
  const heading = useId();
  const { invitations, small, ...actions } = props;
  if (invitations.length === 0) return null;
  return (
    <section aria-labelledby={heading} className="flex flex-col gap-3">
      <h2 id={heading} className="text-base font-semibold">
        {t("app.members.invitations.title")}
      </h2>
      {small ? (
        <ItemGroup role="list" aria-labelledby={heading}>
          {invitations.map((invitation) => (
            <InvitationItem
              key={invitation.id}
              invitation={invitation}
              {...actions}
            />
          ))}
        </ItemGroup>
      ) : (
        <Table aria-labelledby={heading} aria-busy={actions.busy}>
          <TableHeader>
            <TableRow>
              <TableHead scope="col">{t("app.members.invite.email")}</TableHead>
              <TableHead scope="col">{t("app.members.role")}</TableHead>
              <TableHead scope="col">{t("app.members.delivery")}</TableHead>
              <TableHead scope="col">
                {t("app.members.invitations.expires")}
              </TableHead>
              <TableHead scope="col">
                <span className="sr-only">{t("app.members.actions")}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {invitations.map((invitation) => (
              <InvitationRow
                key={invitation.id}
                invitation={invitation}
                {...actions}
              />
            ))}
          </TableBody>
        </Table>
      )}
    </section>
  );
}

/** Where a role stands, from the one that may do least. */
const ORDER: Record<Role, number> = { member: 0, admin: 1, owner: 2 };

/** What is asked before it is done. */
type Question =
  | { kind: "remove" | "leave" | "pass"; member: Member }
  | { kind: "own-role" | "grant"; member: Member; role: Role }
  | { kind: "revoke"; invitation: PendingInvitation };

/** Whether focus can be put back on an element: it is there and enabled. */
function usable(element: HTMLElement | null): element is HTMLElement {
  return (
    element !== null && element.isConnected && !element.matches(":disabled")
  );
}

/**
 * The organization's members in a table. A role is changed from its row and
 * applies at once where the viewer can change it back; removing someone,
 * leaving, revoking an invitation, making someone else the primary owner, and
 * a role change the viewer cannot undo (their own, or one only an owner can
 * take back) ask first. Each handler rejects with what the server answered.
 */
export function MemberList(props: {
  members: readonly Member[];
  viewer: Viewer;
  /** The app's own address, which an invitation link starts with. */
  origin: string;
  onChangeRole: (userId: string, role: Role) => Promise<void>;
  onRemove: (userId: string) => Promise<void>;
  /** Makes them the primary owner in the viewer's place. */
  onPassPrimaryOwner: (userId: string) => Promise<void>;
  onInvite: (input: InvitationInput) => Promise<NewInvitation>;
  /** Where an invitation may place someone; absent with one workspace. */
  places?: InvitationPlaces;
  /** The pending invitations, and whether the installation sends email. */
  invitations: Invitations;
  /** Resend or Copy link: replaces the invitation with a new one. */
  onRenew: (id: string, by: InvitationRenewal) => Promise<NewInvitation>;
  /** Withdraws a pending invitation. */
  onRevoke: (id: string) => Promise<void>;
  copy?: (text: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  const { members } = props;
  // What the page offers follows the viewer's own row in the list just
  // read: the role in the session may be older.
  const own = members.find((member) => member.userId === props.viewer.userId);
  const viewer = own ? { ...props.viewer, role: own.role } : props.viewer;
  const [failure, setFailure] = useState<unknown>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [question, setQuestion] = useState<Question | null>(null);
  // Kept while the dialog closes, so its words do not vanish first.
  const [asked, setAsked] = useState<Question | null>(null);
  // Counts the times the form was opened: each time it starts empty.
  const [inviting, setInviting] = useState({ open: false, turn: 0 });
  const [made, setMade] = useState<MadeInvitation | null>(null);
  // While an invitation is being sent its dialog stays open: closed, the
  // answer would have nowhere to appear, and a link is given only once.
  const [sending, setSending] = useState(false);
  const invite = async (input: InvitationInput) => {
    setSending(true);
    try {
      return await props.onInvite(input);
    } finally {
      setSending(false);
    }
  };
  const { emailing } = props.invitations;
  // Resend and Copy link from the dialog: the new invitation takes the place
  // of the one shown.
  const renewMade = async (by: InvitationRenewal) => {
    if (!made) return;
    setSending(true);
    try {
      const renewed = await props.onRenew(made.id, by);
      setMade({
        email: made.email,
        ...renewed,
        ...(by === "link" ? { replaced: true as const } : {}),
      });
    } finally {
      setSending(false);
    }
  };
  const invitable = rolesToInvite(viewer.role);
  // The button a change or a dialog came from: focus returns there.
  const opener = useRef<HTMLElement | null>(null);
  // Where focus goes when that button is gone, as after a removal.
  const table = useRef<HTMLElement>(null);
  const small = useSmallScreen();
  // Focus is put back when it was lost: the button was disabled while the
  // change ran, or its row is gone. Once more when the change has ended,
  // for a button that was only disabled.
  const restoreFocus = () => {
    const active = document.activeElement;
    if (active && active !== document.body && active !== table.current) return;
    const target = usable(opener.current) ? opener.current : table.current;
    target?.focus();
  };
  const ran = useRef(false);
  useEffect(() => {
    if (busy !== null || !ran.current) return;
    ran.current = false;
    restoreFocus();
  });

  const run = (id: string, step: () => Promise<void>) => {
    setFailure(null);
    setBusy(id);
    ran.current = true;
    step()
      .catch((error: unknown) => setFailure(error))
      .finally(() => setBusy(null));
  };
  const ask = (next: Question, from: HTMLElement | null) => {
    opener.current = from;
    setAsked(next);
    setQuestion(next);
  };
  const confirm = () => {
    if (!question) return;
    const asking = question;
    setQuestion(null);
    if (asking.kind === "revoke") {
      const { id } = asking.invitation;
      run(id, () => props.onRevoke(id));
      return;
    }
    run(asking.member.userId, () => {
      if (asking.kind === "pass") {
        return props.onPassPrimaryOwner(asking.member.userId);
      }
      return asking.kind === "own-role" || asking.kind === "grant"
        ? props.onChangeRole(asking.member.userId, asking.role)
        : props.onRemove(asking.member.userId);
    });
  };

  // A role chosen from a row: at once where the viewer can change it back,
  // otherwise asked first.
  const change = (
    member: Member,
    self: boolean,
    role: Role,
    from: HTMLElement | null,
  ) => {
    if (self) {
      ask({ kind: "own-role", member, role }, from);
    } else if (!reversible(viewer, member, role, members)) {
      ask({ kind: "grant", member, role }, from);
    } else {
      opener.current = from;
      run(member.userId, () => props.onChangeRole(member.userId, role));
    }
  };

  // Resend and Copy link from a row: the dialog opens with the new
  // invitation once the server has made it.
  const renewRow = (
    invitation: PendingInvitation,
    by: InvitationRenewal,
    from: HTMLElement | null,
  ) => {
    opener.current = from;
    setFailure(null);
    setBusy(invitation.id);
    ran.current = true;
    props
      .onRenew(invitation.id, by)
      .then((renewed) => {
        setMade({
          email: invitation.email,
          ...renewed,
          ...(by === "link" ? { replaced: true as const } : {}),
        });
        setInviting(({ turn }) => ({ open: true, turn: turn + 1 }));
      })
      .catch((error: unknown) => setFailure(error))
      .finally(() => setBusy(null));
  };

  const kind = asked?.kind ?? "remove";
  return (
    <>
      <Header>
        {invitable.length > 0 ? (
          <Button
            data-invite
            onClick={(event) => {
              opener.current = event.currentTarget;
              setMade(null);
              setInviting(({ turn }) => ({ open: true, turn: turn + 1 }));
            }}
          >
            <UserPlusIcon aria-hidden="true" />
            {t("app.members.invite")}
          </Button>
        ) : null}
      </Header>
      {failure ? <Failure>{errorMessage(t, failure)}</Failure> : null}
      {small ? (
        <ItemGroup
          ref={table as Ref<HTMLDivElement>}
          role="list"
          aria-label={t("app.members.title")}
          tabIndex={-1}
          aria-busy={busy !== null}
        >
          {members.map((member) => {
            const self = member.userId === viewer.userId;
            return (
              <MemberItem
                key={member.userId}
                member={member}
                self={self}
                give={rolesToGive(viewer, member, members)}
                removable={mayRemove(viewer, member, members)}
                passable={mayPassPrimaryOwner(viewer, member, members)}
                busy={busy !== null}
                onRole={(role, from) => change(member, self, role, from)}
                onRemove={(from) =>
                  ask({ kind: self ? "leave" : "remove", member }, from)
                }
                onPass={(from) => ask({ kind: "pass", member }, from)}
              />
            );
          })}
        </ItemGroup>
      ) : (
        <Table
          ref={table as Ref<HTMLTableElement>}
          tabIndex={-1}
          aria-busy={busy !== null}
        >
          <TableHeader>
            <TableRow>
              <TableHead scope="col">{t("app.members.name")}</TableHead>
              <TableHead scope="col">{t("app.members.role")}</TableHead>
              <TableHead scope="col">{t("app.members.joined")}</TableHead>
              <TableHead scope="col">
                <span className="sr-only">{t("app.members.actions")}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {members.map((member) => {
              const self = member.userId === viewer.userId;
              return (
                <MemberRow
                  key={member.userId}
                  member={member}
                  self={self}
                  give={rolesToGive(viewer, member, members)}
                  removable={mayRemove(viewer, member, members)}
                  passable={mayPassPrimaryOwner(viewer, member, members)}
                  busy={busy !== null}
                  onRole={(role, from) => change(member, self, role, from)}
                  onRemove={(from) =>
                    ask({ kind: self ? "leave" : "remove", member }, from)
                  }
                  onPass={(from) => ask({ kind: "pass", member }, from)}
                />
              );
            })}
          </TableBody>
        </Table>
      )}
      {members.length < 2 &&
      invitable.length > 0 &&
      props.invitations.invitations.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {t("app.members.alone")}
        </p>
      ) : null}
      <PendingInvitations
        invitations={props.invitations.invitations}
        emailing={emailing}
        roles={invitable}
        small={small}
        busy={busy !== null}
        onRenew={renewRow}
        onRevoke={(invitation, from) =>
          ask({ kind: "revoke", invitation }, from)
        }
      />
      <Dialog
        open={question !== null}
        onOpenChange={(open) => {
          if (!open) setQuestion(null);
        }}
        onOpenChangeComplete={(open) => {
          if (!open) restoreFocus();
        }}
      >
        <DialogContent
          // Not to a button that is disabled while the change runs, or gone.
          finalFocus={() => (usable(opener.current) ? opener.current : false)}
        >
          <DialogHeader>
            <DialogTitle>
              {t(`app.members.${kind}.title`, {
                // Both kept apart from the sentence, which may run the
                // other way.
                name:
                  asked && "member" in asked
                    ? `\u2068${asked.member.name}\u2069`
                    : "",
                email:
                  asked?.kind === "revoke"
                    ? `\u2068${asked.invitation.email}\u2069`
                    : "",
                role:
                  asked?.kind === "own-role" || asked?.kind === "grant"
                    ? t(`app.role.${asked.role}`)
                    : "",
              })}
            </DialogTitle>
            <DialogDescription>
              {t(`app.members.${kind}.description`)}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose render={<Button variant="secondary" />}>
              {t("app.members.cancel")}
            </DialogClose>
            <Button variant="destructive" onClick={confirm}>
              {t(`app.members.${kind}.confirm`)}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog
        open={inviting.open}
        onOpenChange={(open, { reason }) => {
          if (open || sending) return;
          // A link shown once is not lost to a stray press, Escape, a swipe
          // or the back gesture: only Done, or the close button, closes it.
          if (made?.link !== undefined && reason !== "close-press") return;
          setInviting(({ turn }) => ({ open: false, turn }));
        }}
      >
        <DialogContent finalFocus={opener} showCloseButton={!sending}>
          {made ? (
            <InvitationMade
              // A new invitation is a new dialog: nothing copied yet.
              key={made.id}
              invitation={made}
              delivery={deliveryOf(props.invitations.invitations, made.id)}
              emailing={emailing}
              origin={props.origin}
              copy={props.copy ?? copyText}
              onRenew={renewMade}
            />
          ) : (
            <InvitationForm
              key={inviting.turn}
              roles={invitable}
              emailing={emailing}
              {...(props.places ? { places: props.places } : {})}
              onInvite={invite}
              onMade={setMade}
            />
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

/** Puts text on the clipboard. Rejects where the browser has no way to. */
async function copyText(text: string): Promise<void> {
  await navigator.clipboard.writeText(text);
}

/**
 * The pending invitations as last read: from the page's loader, then read
 * again while an email is on its way, and after each invitation made.
 */
function useInvitations(api: Api | undefined, loaded: Invitations) {
  // What was read since, for the list the loader gave: a newer load wins.
  const [read, setRead] = useState<{
    from: Invitations;
    list: Invitations;
  } | null>(null);
  const invitations = read?.from === loaded ? read.list : loaded;
  const reads = useRef(0);
  // Each read is numbered: an answer to an older read than the newest is
  // dropped, so a list from before a Resend never replaces one from after.
  const asked = useRef(0);
  const reload = useCallback(async () => {
    if (!api) return;
    const turn = ++asked.current;
    try {
      const list = await listInvitations(api);
      if (turn === asked.current) setRead({ from: loaded, list });
    } catch {
      if (turn !== asked.current) return;
      // Kept as it was; read again later while an email is on its way.
      setRead((last) => ({
        from: loaded,
        list: { ...(last?.from === loaded ? last.list : loaded) },
      }));
    }
  }, [api, loaded]);
  const underWay = emailsUnderWay(invitations.invitations);
  useEffect(() => {
    if (!underWay) {
      reads.current = 0;
      return;
    }
    const timer = setTimeout(() => {
      reads.current += 1;
      void reload();
    }, nextRead(reads.current));
    return () => clearTimeout(timer);
  }, [underWay, invitations, reload]);
  return { invitations, reload };
}

/** The members page: the list, with its changes sent to the server. */
export function MembersPage() {
  const loaded = route.useLoaderData();
  const { api, user, role } = route.useRouteContext();
  const router = useRouter();
  const refresh = useContext(SessionRefresh);
  const { invitations, reload } = useInvitations(api, loaded.invitations);
  if (!api || !user) return null;
  // A change to one's own membership changes what the app may show: the
  // session is read again. Where the page is no longer theirs, its address
  // is left first. From there the change has gone through, and nothing
  // below reports it as refused.
  const reread = async (userId: string, stays: boolean) => {
    if (userId !== user.id || !refresh) return router.invalidate();
    if (!stays) await router.navigate({ to: "/", replace: true });
    await refresh();
  };
  // A refusal the server gave may come from a list that is out of date (a
  // member removed or changed by someone else): the list is read again
  // while the refusal is shown.
  const refused = (error: unknown): never => {
    if (error instanceof ApiError && error.status !== 0) {
      void router.invalidate();
    }
    throw error;
  };
  // A new invitation shows in the list, and the one it replaced goes.
  const listed = (made: NewInvitation) => {
    void reload();
    return made;
  };
  return (
    <MemberList
      members={loaded.members}
      viewer={{ userId: user.id, role }}
      origin={globalThis.location?.origin ?? ""}
      onChangeRole={async (userId, next) => {
        await changeMemberRole(api, userId, next).catch(refused);
        await reread(userId, isAdmin(next));
      }}
      onRemove={async (userId) => {
        await removeMember(api, userId).catch(refused);
        await reread(userId, false);
      }}
      onPassPrimaryOwner={async (userId) => {
        await passPrimaryOwner(api, userId).catch(refused);
        // The Modules page is no longer theirs.
        await reread(user.id, true);
      }}
      onInvite={async (input) => listed(await inviteMember(api, input))}
      {...(loaded.places ? { places: loaded.places } : {})}
      invitations={invitations}
      onRenew={async (id, by) =>
        listed(await renewInvitation(api, id, by).catch(refused))
      }
      onRevoke={async (id) => {
        await revokeInvitation(api, id).catch(refused);
        // Read again before focus is put back, since the row goes.
        await reload();
      }}
    />
  );
}

/** Shown while the list takes long to arrive. */
export function MembersLoading() {
  return (
    <>
      <Header />
      <Loading />
    </>
  );
}

/** Shown when the list could not be read. */
export function MembersFailed({ error }: ErrorComponentProps) {
  return (
    <>
      <Header />
      <Failed error={error} />
    </>
  );
}
