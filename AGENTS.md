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

| Part | Choice | Version rule |
|---|---|---|
| Language | TypeScript, strict mode, ESM only | latest stable |
| Runtime | Bun; Node.js must keep working | Bun 1.4.x, minor pinned; Node.js 24 and 26 |
| HTTP | Fastify | 5.12.2 or newer; never Fastify 4 |
| Database | PostgreSQL with the `pg` driver and Drizzle | |
| Cache, sessions, pub/sub | Valkey (Redis also supported) through `ioredis` | Valkey 9.x |
| Jobs | BullMQ with the `ioredis` adapter | 6.x |
| Auth and SSO | Better Auth with `@better-auth/sso` | 1.7.16 or newer |
| Search | PostgreSQL full-text; optional OpenSearch behind an interface | |
| Frontend | React | |
| Monorepo | Bun workspaces (isolated installs, catalogs) and Nx | |

Container images are Linux only.

## Layout

```
apps/api        Fastify server; composes core and modules
apps/web        React app
apps/docs       Documentation
packages/core   Auth, organizations, permissions, workflows, settings
packages/modules/<name>   One package per module
packages/shared Schemas, types, error codes used by api and web
```

## Commands

Update this section as scaffolding lands.

```sh
bun install          # install everything
bun run dev          # api and web in watch mode
bun run check        # typecheck, lint, module-boundary lint
bun test             # unit tests
bun run test:node    # same tests on Node.js
```

Run `bun run check` and `bun test` before every commit.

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
  both. Use CSS logical properties (`margin-inline-start`, not `margin-left`).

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
