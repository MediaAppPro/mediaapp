# AGENTS.md

Rules for AI agents working in this repository. This file is the single source
of these rules; `CLAUDE.md` imports it.

## Project

MediaApp is a modular media operations platform (projects, work monitoring,
review, archive/MAM, production pipeline, orders, social publishing). One
codebase serves both self-hosted installs and the hosted service.

Current version: `0.0.0`. Nothing is released. Prefer the simplest design that
keeps the rules below; do not build for hypothetical future needs.

## Stack

| Part                     | Choice                                                                  | Version rule                                         |
| ------------------------ | ----------------------------------------------------------------------- | ---------------------------------------------------- |
| Language                 | TypeScript, strict mode, ESM only                                       | latest version supported by typescript-eslint and Nx |
| Runtime                  | Bun; Node.js must keep working                                          | Bun 1.4.x, minor pinned; Node.js 24 and 26           |
| HTTP                     | Fastify                                                                 | 5.12.2 or newer; never Fastify 4                     |
| Database                 | PostgreSQL with the `pg` driver and Drizzle                             |                                                      |
| Cache, sessions, pub/sub | Valkey (Redis also supported) through `ioredis`                         | Valkey 9.x                                           |
| Jobs                     | BullMQ with the `ioredis` adapter                                       | 6.x                                                  |
| Auth and SSO             | Better Auth with `@better-auth/sso`                                     | 1.7.16 or newer                                      |
| Search                   | PostgreSQL full-text; optional OpenSearch behind an interface           |                                                      |
| Frontend                 | React, built with Vite                                                  |                                                      |
| Routing and data loading | TanStack Router, routes built in code; module pages lazy                | exact version in the catalog                         |
| Translations             | i18next with react-i18next; one namespace per module                    | exact version in the catalog                         |
| Components               | shadcn/ui on Base UI, added with its CLI and owned in `packages/ui`     | exact versions in the catalog                        |
| Styling                  | Tailwind CSS, logical properties only (enforced by ESLint)              | exact version in the catalog                         |
| Workflow canvas          | `@xyflow/react`, loaded with the canvas only; its attribution stays     | exact version in the catalog                         |
| Forms                    | TanStack Form, validated by the Zod schemas in `packages/shared`        | exact version in the catalog                         |
| Docs site                | Fumadocs; English root locale, Arabic (`rtl`) second                    |                                                      |
| Tests                    | `bun test` on Bun, Vitest on Node.js, one shared suite                  |                                                      |
| Lint and format          | ESLint with typescript-eslint and the Nx module-boundary rule; Prettier |                                                      |
| Monorepo                 | Bun workspaces (isolated installs, catalogs) and Nx                     |                                                      |

Container images are Linux only.

## Layout

```
apps/api        Fastify server; composes core and module server packages
apps/web        React app (Vite); composes module web packages
apps/docs       Documentation (Fumadocs)
packages/core   Auth, organizations, workspaces, permissions, settings,
                events, workflows, the module registry
packages/shared Schemas, types, error codes; capability contracts and
                event schemas in src/contracts
packages/ui     Shared React components
packages/modules/<id>/server   A module's server package (required)
packages/modules/<id>/web      A module's web package (only if it has a UI)
packages/modules/<id>/notifications   What its notifications say and link to,
                for both (only if it sends any)
```

The module contract (`apps/docs/content/docs/module-contract.mdx`) is the
source of truth for module design. The rules below summarize it; where they
seem to differ, the contract wins and this file must be fixed.

## Commands

Update this section as scaffolding lands.

```sh
bun install          # install everything
docker compose up -d # PostgreSQL and Valkey; copy .env.example to .env first
bun run dev          # api and web in watch mode
bunx nx dev @mediaapp/docs   # docs site on port 3001
bunx nx build @mediaapp/web  # build the web app, and the build id the API reads
bun run check        # typecheck, lint, module-boundary lint, format check
bun run format       # format with Prettier
bun test             # tests on Bun
bun run test:node    # the same tests on Node.js with Vitest
bun run --filter @mediaapp/core db:generate   # generate core migrations
bun run --filter @mediaapp/core db:migrate    # apply core migrations
bunx --bun shadcn@latest add <name> -c packages/ui   # add a shadcn/ui component
bun apps/api/src/sentry-test.ts   # send one test error to SENTRY_DSN, print Sentry's answer
```

The API also applies core migrations when it starts.

`apps/web/layout.html` shows each page with made-up data
(`?page=members&lng=ar&theme=dark`). The layout test opens it in the Chrome
installed on the machine, at 320, 390, 768 and 1280 wide.

After adding a component, make it fit the repository: import its neighbours
by relative path, run `bunx eslint --fix packages/ui` and `bun run format`,
move every string it shows into `packages/ui/src/messages` in both languages,
restyle it to the visual direction (see Frontend rules), check it in Arabic
and in the dark scheme on `/preview.html?lng=ar&theme=dark` (`bun run dev`),
and export it from `packages/ui/src/index.ts`.

`bun run check` is the gate: it refreshes the Nx project graph before linting,
so it catches every module-boundary violation. Run `bun run check`, `bun test`
and `bun run test:node` before every commit. `bun run lint` alone also
refreshes the graph, but it does not typecheck or check formatting.

## Test rules

- One set of test files runs on two runners: `bun test` on Bun and Vitest
  on Node.js. Never split the suite per runner.
- Write tests against the shared Jest-style API only: `describe`, `it`,
  `expect`, `beforeEach`, `afterEach`, `beforeAll`, `afterAll`, `vi.fn`,
  `vi.spyOn`. Use them as globals.
- Test files never import from `bun:test` or `vitest`.
- No module mocking (`vi.mock`, `mock.module`). Pass dependencies in and
  replace them in tests (dependency injection).
- If a test cannot run on both runners, stop and raise it with the owner
  instead of working around it.

## Lint and format rules

- ESLint with typescript-eslint handles code rules; Prettier handles
  formatting. Do not add formatting rules to ESLint.
- The Nx module-boundary rule (`@nx/enforce-module-boundaries`) enforces the
  architecture rules below. Do not disable it, inline or in config.
- `better-tailwindcss/enforce-logical-properties` refuses physical Tailwind
  classes (`ml-4`, `text-left`) in favour of logical ones (`ms-4`,
  `text-start`). Do not disable it, inline or in config.

## Architecture rules

1. **Imports follow one table.** The Nx boundary lint enforces it; do not
   disable it.

   | From                 | May import                              | Nx tag                      |
   | -------------------- | --------------------------------------- | --------------------------- |
   | `apps/api`           | `core`, `shared`, any module server     | `type:api`                  |
   | `apps/web`           | `shared`, `ui`, any module web          | `type:web`                  |
   | module server        | `core`, `shared`, its own notifications | `type:module-server`        |
   | module web           | `shared`, `ui`, its own notifications   | `type:module-web`           |
   | module notifications | `shared`                                | `type:module-notifications` |
   | `core`               | `shared`                                | `type:core`                 |
   | `ui`                 | `shared`                                | `type:ui`                   |
   | `shared`             | nothing else                            | `type:shared`               |

2. **Modules never import each other,** on either side. They talk through
   events and capabilities whose interfaces and schemas live in
   `packages/shared/src/contracts`, named after the capability, never after
   the module. A module never queries another module's raw tables and never
   adds a foreign key to them. It may `SELECT` only from a read-only view the
   other module lists under `publishes` and it lists under `reads`, while that
   module is enabled, and must handle that module being absent or disabled.
   Foreign keys to core's organization and user tables are allowed, but never
   to core's items table: a module stores an item's id as a plain value.
3. **Every module has a manifest.** The server package exports one
   `defineModule(...)`; a web package exports one `defineWebModule(...)`.
   What a notification says, in both languages, and where it leads is
   declared once, in the module's `notifications` package (core's is in
   `packages/shared`), and both manifests take it from there.
   A module lists the capabilities it can use under `uses`; it may never
   require another module, and must work when a used capability is absent.
4. **A module reaches everything through `ctx`.** It never imports a database
   pool, a cache client or another module directly. Its routes are a Fastify
   plugin mounted at `/api/m/<module-id>`.
5. **Installed and enabled are different.** Installed is the list in the app,
   decided at build time. Enabled is a per-organization row in the database.
   Core enforces enabled state for routes, jobs, event delivery, capabilities
   and the web app; modules do not check it themselves.
6. **Disabling a module must not break another.** Disabling keeps the
   module's data. The only block on disabling is an active workflow that uses
   the module.
7. **Every job declares `whenDisabled`:** `expire` (with `expireAfter`),
   `resume` or `hold`. There is no default; a manifest with a job that omits
   it is rejected at startup. When unsure, choose `hold`.
8. **At most one provider per capability.** A required capability has exactly
   one provider (an installed module, otherwise the core default); an
   optional one has zero or one. Two installed providers of the same
   capability stop the application at startup. There are no priorities and no
   per-organization choice of provider.
9. **Core does not know module names.** No `if (module === "mam")` in core.
10. **Workspaces divide an organization; roles are per workspace.** Every
    organization has at least one workspace; workspace 0 can never be
    archived or deleted. Only owners and admins can open an archived
    workspace (`core.visible_workspaces()` leaves it out for everyone else;
    event handlers and jobs still see it). Members, items, programmes and the archive belong to
    the organization; data a module marks as workspace-level belongs to one
    workspace. Organization roles stay owner, admin and member. Workspace
    roles are one list per organization, each a set of workspace-scoped
    permissions. A person holds at most one role directly in a workspace,
    plus the roles of their teams there; their permissions there are the
    union of these roles. Grants only add; there are no denials. Owners and
    admins hold every workspace-scoped permission in every workspace.
11. **Every permission and notification type declares its `scope`:**
    `organization` or `workspace`. A module checks a workspace-scoped
    permission with `ctx.can(permission, { workspace })`, where `workspace`
    is the workspace's id, never its number (by default `ctx.workspace`;
    with no workspace the answer is `false`), in the record's own workspace
    when it acts on an existing record. A request names its workspace by id
    in the `x-mediaapp-workspace` header, and every workspace-level route
    carries `config: { workspace: "required" }`, so core refuses it without
    one (`error.workspace.required`). A workspace-scoped notification is
    sent with the workspace's id (core refuses it otherwise and never takes
    it from `ctx.workspace`); core delivers it only to recipients who can
    open that workspace and stores the id on the inbox row. A module never
    reads core's workspace or role tables. Modules stay enabled per
    organization, never per workspace.

## Data rules

- Every table that holds organization data has an `org_id` column and a
  PostgreSQL Row-Level Security policy, including join tables.
- A workspace-level table also has a `workspace_id` column holding the
  workspace's id as a plain value (never its number; a module's table has no
  foreign key to it), and
  its policy has `workspace_id = any ((select core.visible_workspaces())::uuid[])`
  next to the `org_id` test. The scalar subquery runs once per statement (an
  InitPlan), never once per row. Core checks every table with a
  `workspace_id` column and refuses to start if its policy does not. The
  function lists every workspace for owners, admins, event handlers and
  jobs, and the open workspaces a member belongs to; any other transaction
  gets an empty list and sees no workspace-level rows.
- The one exception: Better Auth's tables in the `auth` schema hold
  identities, which exist across organizations. They have no `org_id` and no
  Row-Level Security, and only core reads or writes them.
- Each module owns one PostgreSQL schema named after its `id`. Its
  migrations live in its server package and touch only that schema.
  Migrations run for every installed module, enabled or not.
- Set the organization context inside each transaction with
  `set_config('app.org_id', $1, true)`. Never set it on a pooled connection
  outside a transaction.
- Use named prepared statements for hot queries.
- Schema changes go through migrations owned by the package that owns the table.

## Transaction rules

- There is no request-wide transaction. Open a transaction (`ctx.db.tx`)
  only around the statements that must succeed or fail together, and close it
  before doing anything slow.
- No external I/O inside a transaction: no HTTP calls, no storage, no AI
  providers, no waiting on a queue.
- No module-to-module capability calls inside a transaction. A core function
  marked as transaction-safe (creating an item is the first) may run inside a
  module's transaction when the module passes its transaction.
- Slow work follows one pattern: transaction 1 records the intent and
  enqueues a job through the outbox; the job does the external work with no
  transaction open; transaction 2 records the result.
- Flexible metadata goes in `jsonb` columns, not in new tables per field.
- Events that must not be lost are written to an outbox table in the same
  transaction as the data change, then relayed to BullMQ.

## Runtime rules

- Do not use Bun-only APIs in application code: no `Bun.sql`, `Bun.redis`,
  `Bun.serve`, `Bun.file`, `bun:sqlite`. Use `node:` modules and npm packages.
- If a Bun-specific path is ever justified, put it behind an adapter in `core`
  with a Node implementation next to it.
- CI runs the test suite on Bun and on Node.js. Both must pass.
- Upgrade Bun only in its own pull request, with CI green on both runtimes.

## Dependency rules

- Ask before adding a dependency.
- Shared versions are declared once in the workspace catalog.
- Enable only the Better Auth plugins a feature needs. Authorization
  (roles and permissions) is our own code in `core`, not an auth-library plugin.
- Declare `pino` and `pino-pretty` as direct dependencies where they are used.
- Security updates for Fastify and Better Auth are applied as soon as they
  are published.

## Configuration rules

- Environment variables are only for what the system needs to boot: database
  URL, cache URL, encryption key, and a small number of deployment flags.
- Everything else (storage backends, AI providers, integrations, SSO
  providers) is configured in the admin panel and stored in the database.
- Outbound email is configured in the environment (`SMTP_URL`,
  `EMAIL_FROM`), because it is the same for the whole install.
- Secrets stored in the database are encrypted with the key from the
  environment. Never log them and never return them to the frontend.
- The one secret ever logged is the first-run setup token, printed at startup
  only while no organization exists.
- Never add a setting to `.env.example` without being asked.

## API and i18n rules

- The backend never returns human-readable text. It returns stable codes
  (`error.asset.not_found`) plus parameters. The frontend translates.
- Emails, notifications and exports are rendered on the server using the
  locale saved in the user's profile.
- Request and response schemas live in `packages/shared` and are the single
  source for validation, TypeScript types and OpenAPI. They are Zod schemas,
  built from the shared blocks in `packages/shared/src/schemas/common.ts`
  (`id`, `timestamp`, `email`, `slug`), and routes declare them with
  `defineRoutes`.
- HTTP request schemas refuse unknown fields (strict objects). Event payload
  schemas ignore unknown fields, because payloads only gain optional fields
  and a handler must accept a payload from a newer emitter.
- Every string and array in a request schema has an upper bound. A test in
  `packages/shared` checks every route declared with `defineRoutes`.
- English and Arabic are both first-class. Every user-facing string ships in
  both, and so does every docs page in `apps/docs`. Use CSS logical
  properties (`margin-inline-start`, not `margin-left`).

## Frontend rules

- Look and motion follow `packages/ui/ui-direction-f.md`. Its tokens are the
  theme in `packages/ui/src/styles/globals.css`, which maps them onto the
  shadcn/ui variables. Pages and modules use the theme's utilities and define
  no colours, radii, shadows, durations or easings of their own.
- `accent` is the brand colour and appears in very few places per screen. A
  registry component that hovers with `bg-accent` is changed to `bg-tint` or
  `bg-block`.
- Motion is for feedback, not decoration. Respect `prefers-reduced-motion`.
- Sound is limited to soft, short clicks and is off by default.
- The app is cached long-term. When the server version differs from the
  loaded version, show the update button; do not reload on your own.
- Bug report and feedback entries in the user menu are part of the core shell.
  They are always present and have no setting that hides them.

## Out of scope for now

Do not add these unless an issue explicitly asks for them:

- Video transcoding, conversion or `ffmpeg`
- Streaming or playback services
- Payment or plan-purchase flows

The product works with files and timecodes, not with video processing.

## Git workflow

- Trunk-based. Branch from `main`, open a pull request to `main`.
- Branch names: `feat/<issue>-short-name`, `fix/<issue>-short-name`,
  `chore/...`, `docs/...`.
- One issue per pull request. Keep pull requests small.
- Commit messages follow Conventional Commits:
  `feat(mam): add collection tree`.
- Unfinished work merges behind a feature flag, not on a long-lived branch.
- Versions stay at `0.0.x` until the first official release. Releases are tags.
- Never force-push `main`. Never commit secrets or `.env` files.

## Issues, research and the project board

- Every change starts from a GitHub issue. If none exists, propose one first.
- All issues are tracked on the public GitHub project board of the
  `MediaAppPro` organization. The board is the source of truth for what is
  planned, in progress and done.
- Board columns: `Backlog`, `Research`, `Ready`, `In progress`, `In review`,
  `Done`. Move the issue when its state changes; link the pull request to it.
- A feature issue enters `Ready` only after its research section is written:
  how established products solve the same problem, what we adopt, and what we
  leave out and why.
- An issue is done when the code is merged, tests pass on Bun and Node.js,
  both languages are complete, and the docs in `apps/docs` are updated.

## When unsure

Ask before changing a rule in this file, touching authentication or
permissions, or altering a migration that has been merged.
