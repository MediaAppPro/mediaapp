// The Email section of the organization's settings (#104), for owners: the
// status and the test button. The router loads in memory against a made-up
// API and React renders to a string; pressing is checked in a browser.
import {
  type Bootstrap,
  EMAIL_STEPS,
  type EmailStatus,
  type Locale,
  emailRoutes,
} from "@mediaapp/shared";
import { createMemoryHistory } from "@tanstack/react-router";
import { renderToString } from "react-dom/server";
import { type Api, ApiError } from "./api.ts";
import { App } from "./app.tsx";
import { getEmailStatus, sendTestEmail } from "./email-admin.ts";
import { EXPLAINED_ERRORS, errorMessage } from "./explain.ts";
import { createI18n } from "./i18n.ts";
import { createAppRouter } from "./router.tsx";

/** The server sees to it that only owners get `emailSettings`. */
const bootstrap = (
  role: Bootstrap["role"],
  emailSettings = role === "owner",
): Bootstrap => ({
  orgId: "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0c12",
  orgName: "Northern Studio",
  role,
  primaryOwner: role === "owner",
  modules: [],
  permissions: [],
  emailSettings,
  workspaces: [],
  workspace: null,
  manageMembersIn: [],
  leadsTeam: false,
  severalWorkspaces: false,
});

function fakeApi(status: EmailStatus) {
  const calls: unknown[] = [];
  const api = (async (route: unknown) => {
    calls.push(route);
    if (route === emailRoutes.getEmailStatus) return { status };
    if (route === emailRoutes.sendTestEmail) return { sent: true };
    return { members: [], modules: [] };
  }) as Api;
  return { api, calls };
}

async function renderAt(
  path: string,
  role: Bootstrap["role"],
  status: EmailStatus = "configured",
  locale: Locale = "en",
  emailSettings?: boolean,
) {
  const i18n = await createI18n(locale, []);
  const { api, calls } = fakeApi(status);
  const router = createAppRouter({
    modules: [],
    bootstrap: bootstrap(role, emailSettings),
    api,
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  await router.load();
  return { html: renderToString(<App i18n={i18n} router={router} />), calls };
}

/** The opening tag of the first element whose tag contains `text`. */
const tagWith = (html: string, text: string) =>
  html.match(new RegExp(`<[^>]*${text}[^>]*>`))?.[0] ?? "";

describe("the email section", () => {
  it("shows owners the status and the test button", async () => {
    const { html, calls } = await renderAt("/settings/email", "owner");
    expect(calls).toEqual([emailRoutes.getEmailStatus]);
    expect(html).toContain("<h1");
    expect(html).toContain("Set up");
    expect(html).toContain("MediaApp can send email.");
    const button = tagWith(html, "button[^>]*>Send a test email to me");
    expect(html).toContain("Send a test email to me");
    expect(button).not.toContain(' disabled=""');
    expect(html).toContain('href="/settings/email"');
  });

  it("turns the test button off while email is not set up or not valid", async () => {
    for (const [status, help] of [
      ["not_configured", "No mail server is set up for this install."],
      ["invalid", "The email settings in the server&#x27;s environment"],
    ] as const) {
      const { html } = await renderAt("/settings/email", "owner", status);
      expect(html).toContain(help);
      expect(tagWith(html, "button[^>]*>Send a test email to me")).toContain(
        ' disabled=""',
      );
    }
  });

  it("is written in Arabic", async () => {
    const { html } = await renderAt(
      "/settings/email",
      "owner",
      "invalid",
      "ar",
    );
    expect(html).toContain("غير صالح");
    expect(html).toContain("أرسل رسالة اختبار إليّ");
  });

  it("is not found for admins and members, who see no link to it", async () => {
    for (const role of ["admin", "member"] as const) {
      const { html, calls } = await renderAt("/settings/email", role);
      expect(html).toContain("This page does not exist");
      expect(calls).not.toContain(emailRoutes.getEmailStatus);
    }
    const admin = await renderAt("/settings/modules", "admin");
    expect(admin.html).toContain('href="/settings/members"');
    expect(admin.html).not.toContain('href="/settings/email"');
    const owner = await renderAt("/settings/modules", "owner");
    expect(owner.html).toContain('href="/settings/members"');
    expect(owner.html).toContain('href="/settings/email"');
  });

  it("is not found, with no link to it, where the server says it is unavailable", async () => {
    const page = await renderAt(
      "/settings/email",
      "owner",
      "configured",
      "en",
      false,
    );
    expect(page.html).toContain("This page does not exist");
    expect(page.calls).not.toContain(emailRoutes.getEmailStatus);
    const nav = await renderAt(
      "/settings/modules",
      "owner",
      "configured",
      "en",
      false,
    );
    expect(nav.html).toContain('href="/settings/members"');
    expect(nav.html).not.toContain('href="/settings/email"');
  });

  it("reads the status and sends the test email through the API", async () => {
    const { api, calls } = fakeApi("configured");
    expect(await getEmailStatus(api)).toBe("configured");
    await sendTestEmail(api);
    expect(calls).toEqual([
      emailRoutes.getEmailStatus,
      emailRoutes.sendTestEmail,
    ]);
  });

  it("explains every code a test email can fail with, in both languages", async () => {
    const codes = [
      ...EMAIL_STEPS.map((step) => `error.email.${step}`),
      "error.email.not_configured",
      "error.email.address_unverified",
      "error.email.rate_limited",
      "error.email.timeout",
    ];
    for (const locale of ["en", "ar"] as const) {
      const i18n = await createI18n(locale, []);
      const general = i18n.t("app.error.general");
      for (const code of codes) {
        expect(EXPLAINED_ERRORS).toContain(code);
        const sentence = errorMessage(i18n.t, new ApiError(502, code));
        expect(sentence).not.toBe(general);
        expect(sentence).not.toContain("app.error");
      }
    }
    const en = await createI18n("en", []);
    expect(
      errorMessage(
        en.t,
        new ApiError(429, "error.email.rate_limited", { retryAfter: 12 }),
      ),
    ).toBe("A test email was just sent. Try again in 12 seconds.");
    expect(
      errorMessage(
        en.t,
        new ApiError(502, "error.email.auth", { step: "auth", replyCode: 535 }),
      ),
    ).toBe(
      "The mail server refused the sign-in. Check the user and the password.",
    );
  });
});
