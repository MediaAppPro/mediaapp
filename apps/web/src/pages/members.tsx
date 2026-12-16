import { INVITATION_DAYS, type Role, accountRoutes } from "@mediaapp/shared";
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
  UserPlusIcon,
} from "lucide-react";
import {
  type ReactNode,
  type Ref,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { ApiError } from "../api.ts";
import { checkForm, errorMessage } from "../explain.ts";
import {
  type InvitationInput,
  type Member,
  type Viewer,
  changeMemberRole,
  fullLink,
  invitationRequest,
  inviteMember,
  mayRemove,
  removeMember,
  reversible,
  rolesToGive,
  rolesToInvite,
} from "../member-admin.ts";
import { isAdmin } from "../module-admin.ts";
import { SessionRefresh } from "../refresh.ts";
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
 * An invitation that was made: for whom, the link if there is one, and
 * whether it was emailed.
 */
export interface MadeInvitation {
  email: string;
  link?: string;
  emailed?: true;
}

/**
 * What is shown once an invitation is made: that it is on its way when it
 * was emailed, and the link, which the server gives only this once, with a
 * button that copies it.
 */
export function InvitationMade(props: {
  invitation: MadeInvitation;
  /** The app's own address, which the link starts with. */
  origin: string;
  /** Puts text on the clipboard. Rejects where the browser refuses. */
  copy: (text: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  const field = useRef<HTMLInputElement>(null);
  const label = useId();
  const [copied, setCopied] = useState<"yes" | "refused" | null>(null);
  const { email, link, emailed } = props.invitation;
  const sent = emailed === true || link === undefined;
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

  return (
    <>
      <DialogHeader>
        <DialogTitle>
          {sent
            ? t("app.members.invite.sent.title")
            : t("app.members.invite.link.title", { email })}
        </DialogTitle>
        <DialogDescription>
          {link === undefined
            ? t("app.members.invite.sent", { email })
            : emailed === true
              ? t("app.members.invite.sent.link", {
                  email,
                  count: INVITATION_DAYS,
                })
              : t("app.members.invite.link", { count: INVITATION_DAYS })}
        </DialogDescription>
      </DialogHeader>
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
        <DialogClose render={<Button />}>
          {t("app.members.invite.done")}
        </DialogClose>
      </DialogFooter>
    </>
  );
}

/** The invitation form: an email address and one of the roles on offer. */
function InvitationForm(props: {
  roles: readonly Role[];
  onInvite: (
    input: InvitationInput,
  ) => Promise<{ link?: string; emailed?: true }>;
  onMade: (invitation: MadeInvitation) => void;
}) {
  const { t } = useTranslation();
  const [failure, setFailure] = useState<unknown>(null);
  const element = useRef<HTMLFormElement>(null);
  const roleLabel = useId();
  const roleHelp = useId();
  const form = useForm({
    defaultValues: { email: "", role: "member" as Role },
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
        const { link, emailed } = await props.onInvite(value);
        props.onMade({
          email,
          ...(link === undefined ? {} : { link }),
          ...(emailed === undefined ? {} : { emailed }),
        });
      } catch (error) {
        setFailure(error);
      }
    },
  });

  return (
    <form
      ref={element}
      noValidate
      className="flex flex-col gap-6"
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

function MemberRow(props: {
  member: Member;
  self: boolean;
  /** The roles that may be given to this member, besides their own. */
  give: readonly Role[];
  removable: boolean;
  busy: boolean;
  /** Each is told the button it came from, where focus returns to. */
  onRole: (role: Role, from: HTMLElement | null) => void;
  onRemove: (from: HTMLElement) => void;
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
  busy: boolean;
  onRole: (role: Role, from: HTMLElement | null) => void;
  onRemove: (from: HTMLElement) => void;
}) {
  const { t } = useTranslation();
  const menu = useRef<HTMLButtonElement>(null);
  // What was chosen waits until the sheet has gone: a sheet never opens on
  // top of another.
  const chosen = useRef<(() => void) | null>(null);
  const { member, self, give, busy } = props;
  const actionable = give.length > 0 || props.removable;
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
      <Badge>{t(`app.role.${member.role}`)}</Badge>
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
            {give.length > 0 && props.removable ? (
              <DropdownMenuSeparator />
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

/** Where a role stands, from the one that may do least. */
const ORDER: Record<Role, number> = { member: 0, admin: 1, owner: 2 };

/** What is asked before it is done. */
type Question =
  | { kind: "remove" | "leave"; member: Member }
  | { kind: "own-role" | "grant"; member: Member; role: Role };

/** Whether focus can be put back on an element: it is there and enabled. */
function usable(element: HTMLElement | null): element is HTMLElement {
  return (
    element !== null && element.isConnected && !element.matches(":disabled")
  );
}

/**
 * The organization's members in a table. A role is changed from its row and
 * applies at once where the viewer can change it back; removing someone,
 * leaving, and a role change the viewer cannot undo (their own, or one only
 * an owner can take back) ask first. Each handler rejects with what the
 * server answered.
 */
export function MemberList(props: {
  members: readonly Member[];
  viewer: Viewer;
  /** The app's own address, which an invitation link starts with. */
  origin: string;
  onChangeRole: (userId: string, role: Role) => Promise<void>;
  onRemove: (userId: string) => Promise<void>;
  onInvite: (
    input: InvitationInput,
  ) => Promise<{ link?: string; emailed?: true }>;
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

  const run = (userId: string, step: () => Promise<void>) => {
    setFailure(null);
    setBusy(userId);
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
    run(asking.member.userId, () =>
      asking.kind === "own-role" || asking.kind === "grant"
        ? props.onChangeRole(asking.member.userId, asking.role)
        : props.onRemove(asking.member.userId),
    );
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

  const kind = asked?.kind ?? "remove";
  return (
    <>
      <Header>
        {invitable.length > 0 ? (
          <Button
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
                busy={busy !== null}
                onRole={(role, from) => change(member, self, role, from)}
                onRemove={(from) =>
                  ask({ kind: self ? "leave" : "remove", member }, from)
                }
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
                  busy={busy !== null}
                  onRole={(role, from) => change(member, self, role, from)}
                  onRemove={(from) =>
                    ask({ kind: self ? "leave" : "remove", member }, from)
                  }
                />
              );
            })}
          </TableBody>
        </Table>
      )}
      {members.length < 2 && invitable.length > 0 ? (
        <p className="text-sm text-muted-foreground">
          {t("app.members.alone")}
        </p>
      ) : null}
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
                name: asked?.member.name ?? "",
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
              invitation={made}
              origin={props.origin}
              copy={props.copy ?? copyText}
            />
          ) : (
            <InvitationForm
              key={inviting.turn}
              roles={invitable}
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

/** The members page: the list, with its changes sent to the server. */
export function MembersPage() {
  const members = route.useLoaderData();
  const { api, user, role } = route.useRouteContext();
  const router = useRouter();
  const refresh = useContext(SessionRefresh);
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
  return (
    <MemberList
      members={members}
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
      onInvite={(input) => inviteMember(api, input)}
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
