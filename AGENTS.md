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
| Docs site                | Fumadocs; English root locale, Arabic (`rtl`) second                    |                                                      |
| Tests                    | `bun test` on Bun, Vitest on Node.js, one shared suite                  |                                                      |
| Lint and format          | ESLint with typescript-eslint and the Nx module-boundary rule; Prettier |                                                      |
| Monorepo                 | Bun workspaces (isolated installs, catalogs) and Nx                     |                                                      |

Container images are Linux only.

## Layout

```
apps/api        Fastify server; composes core and modules
apps/web        React app (Vite)
apps/docs       Documentation (Fumadocs)
packages/core   Auth, organizations, permissions, workflows, settings
packages/modules/<name>   One package per module
packages/shared Schemas, types, error codes used by api and web
```

## Commands

Update this section as scaffolding lands.

```sh
bun install          # install everything
docker compose up -d # PostgreSQL and Valkey; copy .env.example to .env first
bun run dev          # api and web in watch mode
bunx nx dev @mediaapp/docs   # docs site on port 3001
bun run check        # typecheck, lint, module-boundary lint, format check
bun run format       # format with Prettier
bun test             # tests on Bun
bun run test:node    # the same tests on Node.js with Vitest
bun run --filter @mediaapp/core db:generate   # generate core migrations
bun run --filter @mediaapp/core db:migrate    # apply core migrations
```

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

## Architecture rules

1. **Modules never import each other.** A module may import `core` and
   `shared` only. Modules talk through events and through interfaces declared
   in `shared`. The Nx boundary lint enforces this; do not disable it.
2. **Every module has a manifest** declaring what it provides, what it
   requires, its permissions, its routes and its migrations.
3. **A module is a Fastify plugin.** It registers its own routes, hooks and
   decorators inside its own scope.
4. **Installed and enabled are different.** Installed is decided at build time.
   Enabled is a per-organization setting in the database. Always check enabled
   state at the route and job level.
5. **Disabling a module must not break another.** If code needs a capability
   from another module, it asks for the interface and handles its absence.
   The only block on disabling is an active workflow that uses the module.
6. **Core does not know module names.** No `if (module === "mam")` in core.
7. **The web app imports only `shared`.** How module UI reaches the web app
   will be decided in the module contract.

## Data rules

- Every table that holds organization data has an `org_id` column and a
  PostgreSQL Row-Level Security policy. No exceptions, including join tables.
- Set the organization context inside the request transaction with
  `set_config('app.org_id', $1, true)`. Never set it on a pooled connection
  outside a transaction.
- Use named prepared statements for hot queries.
- Schema changes go through migrations owned by the package that owns the table.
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
- Secrets stored in the database are encrypted with the key from the
  environment. Never log them and never return them to the frontend.
- Never add a setting to `.env.example` without being asked.

## API and i18n rules

- The backend never returns human-readable text. It returns stable codes
  (`error.asset.not_found`) plus parameters. The frontend translates.
- Emails, notifications and exports are rendered on the server using the
  locale saved in the user's profile.
- Request and response schemas live in `packages/shared` and are the single
  source for validation, TypeScript types and OpenAPI.
- English and Arabic are both first-class. Every user-facing string ships in
  both, and so does every docs page in `apps/docs`. Use CSS logical
  properties (`margin-inline-start`, not `margin-left`).

## Frontend rules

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
