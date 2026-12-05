# MediaApp

**Modular media operations platform.**

[MediaApp.pro](https://mediaapp.pro)

> **Status: pre-release (`0.0.0`).** MediaApp is in early development. Nothing
> here is ready for production, and the installation steps below describe the
> target, not something you can run today.

## What it is

MediaApp gives media teams (broadcasters, production houses, agencies) one
place to plan, produce, review, archive, sell and publish their work.

It is built as independent modules. You enable only the ones you need, and a
team that only wants an archive never has to adopt project management to get it.

| Module              | What it does                                            | Status         |
| ------------------- | ------------------------------------------------------- | -------------- |
| Projects            | Media project management: tasks, assignments, deadlines | Planned, first |
| Work monitoring     | Follow work in progress and review each team's output   | Planned, first |
| Review              | Timecoded review and approval of media                  | Planned, next  |
| Archive & MAM       | Store, describe, search and retrieve media assets       | Planned, next  |
| Production pipeline | Manage a production line from idea to delivery          | Planned        |
| Orders & sales      | Order intake and sales for media agencies               | Planned        |
| Social publishing   | Schedule and publish programs to social networks        | Planned        |

Disabling a module never breaks another one. The only exception is an active
workflow that uses the module: change the workflow first, then disable it.

## Platform features

Every module runs on the same core:

- **Sign-in:** email, social sign-in, SSO (OIDC and SAML), SMS one-time codes
- **Permissions:** fine-grained roles and access per area
- **Workflows:** production, maintenance, development and review flows
- **Structure:** organizations, workspaces, media outlets, teams and groups
- **Setup wizard:** a short, multilingual wizard with examples and guidance
- **AI:** an MCP server so AI assistants can work with your data, and AI
  providers that an admin adds or removes from the panel
- **Integrations:** apps and bots for external systems, plus Slack, Mattermost
  and Telegram
- **Languages:** English and Arabic (right-to-left) from day one, with more to
  follow
- **Storage:** local disk or S3-compatible storage (such as MinIO), chosen in
  the wizard and changeable in settings
- **Search:** PostgreSQL full-text search by default, OpenSearch as an option
- **Feedback:** bug report and feedback forms in the user menu
- **Monitoring:** optional Sentry integration

## Stack

| Layer                    | Choice                                    |
| ------------------------ | ----------------------------------------- |
| Language                 | TypeScript                                |
| Runtime                  | Bun, with Node.js as a supported fallback |
| HTTP framework           | Fastify                                   |
| Database                 | PostgreSQL 17 or later                    |
| Cache, sessions, pub/sub | Valkey (Redis also supported)             |
| Job queue                | BullMQ                                    |
| Authentication           | Better Auth                               |
| Search                   | PostgreSQL full-text, optional OpenSearch |
| Frontend                 | React                                     |
| Monorepo                 | Bun workspaces and Nx                     |

## Getting started

Not available yet. The target is a single command:

```sh
docker compose up
```

followed by the setup wizard in your browser. This section will be replaced
with real instructions when the first installable version ships.

## Repository layout

```
apps/
  api/         Backend (Fastify)
  web/         Frontend (React)
  docs/        Documentation site
packages/
  core/        Auth, organizations, permissions, workflows
  modules/     One folder per module (projects, monitoring, ...)
  shared/      Schemas, types and error codes shared by api and web
```

## Configuration

Environment variables hold only the connections the system needs to boot:
database, cache and the encryption key. Everything that changes during normal
use (storage, AI providers, integrations) is set in the admin panel and stored
in the database, with secrets encrypted.

## Contributing

Contributions are welcome once the foundation is in place.

- Work is tracked in GitHub issues on the public project board of the
  `MediaAppPro` organization. The board shows what is planned, in progress and
  done.
- Larger features start with a short research note in the issue before any
  code.
- Branch from `main`, open a pull request to `main`, keep it small.
- Commit messages follow [Conventional Commits](https://www.conventionalcommits.org/).
- Agents are welcome: `AGENTS.md` holds the rules they follow.

See [`CONTRIBUTING.md`](./CONTRIBUTING.md) for the full guide.

## License

MediaApp is source-available under the PolyForm Shield License 1.0.0. You can
use, modify and self-host it for your own organization without limits. You may
not use it to provide a product or service that competes with MediaApp.

See `LICENSE.md` for the full text.
