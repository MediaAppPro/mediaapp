# Contributing to MediaApp

Thank you for wanting to help. This guide explains how work moves through the
project, so that your contribution can be reviewed and merged quickly.

MediaApp is at version `0.0.0`. The foundation is still being built, and some
steps below describe the target setup. If a command does not exist yet, the
issue you are working on will say what to run instead.

## Ways to contribute

- **Report a bug** with the bug report form in the app's user menu, or open a
  GitHub issue using the bug template.
- **Suggest an improvement** with the feedback form in the app, or open a
  GitHub issue using the feature template.
- **Pick up an issue** from the `Ready` column of the project board. Issues
  labelled `good first issue` are a good place to start.
- **Improve the docs** in `apps/docs`.
- **Translate.** English and Arabic ship from day one; more languages are
  welcome once the string catalog is stable.

Security problems are the exception: do not open a public issue. See
[Reporting a security problem](#reporting-a-security-problem).

## How work is tracked

All work lives on the public GitHub project board of the `MediaAppPro`
organization. The board is the source of truth.

| Column        | Meaning                                        |
| ------------- | ---------------------------------------------- |
| `Backlog`     | Accepted idea, not yet researched              |
| `Research`    | Someone is writing the research section        |
| `Ready`       | Researched and specified; open to be picked up |
| `In progress` | Assigned and being built                       |
| `In review`   | Pull request open                              |
| `Done`        | Merged                                         |

Before you start, comment on the issue so it can be assigned to you. This
avoids two people building the same thing.

### Research comes first

A feature issue moves to `Ready` only after its research section is written.
The section answers three questions:

1. How do established products solve this problem?
2. What do we adopt from them?
3. What do we leave out, and why?

Bug fixes and small chores do not need a research section.

## Setting up

You need [Bun](https://bun.sh) 1.4.x, Docker, and Git.

```sh
git clone https://github.com/MediaAppPro/mediaapp.git
cd mediaapp
bun install
docker compose up -d      # PostgreSQL and Valkey
cp .env.example .env      # then set ENCRYPTION_KEY (openssl rand -base64 32)
bun run dev               # api and web in watch mode
```

The tests use the database and the cache, so keep `docker compose up -d`
running while you test.

Use `bun` for installing packages. Do not commit lockfiles from npm, Yarn or
pnpm.

## Making a change

The project uses trunk-based development.

1. Fork the repository and create a branch from `main`:
   `feat/<issue>-short-name`, `fix/<issue>-short-name`, `docs/...` or
   `chore/...`.
2. Keep the change small and focused on one issue.
3. Run the checks:

   ```sh
   bun run check        # typecheck, lint, module-boundary lint
   bun test             # tests on Bun
   bun run test:node    # the same tests on Node.js
   ```

4. Open a pull request to `main` and link the issue.

Unfinished features merge behind a feature flag. Long-lived branches are not
used.

### Commit messages

Commits follow [Conventional Commits](https://www.conventionalcommits.org/):

```
feat(projects): add task deadlines
fix(core): reject expired invitation tokens
docs: explain storage settings
```

The scope is the module or package name.

### Pull request checklist

- [ ] Linked to an issue on the board
- [ ] Checks pass on Bun and on Node.js
- [ ] New behavior has tests
- [ ] Every user-facing string exists in English and Arabic
- [ ] The backend returns codes, not text
- [ ] No module imports another module
- [ ] New organization data has `org_id` and a Row-Level Security policy
- [ ] Docs in `apps/docs` are updated when behavior changes
- [ ] No secrets, `.env` files or local agent files are included

## Rules of the codebase

The full technical rules are in [`AGENTS.md`](./AGENTS.md). They apply to
people and to AI agents equally. The ones that most often block a review:

- Modules import only `core` and `shared`, never each other.
- No Bun-only APIs in application code; Node.js must keep working.
- Configuration that changes during normal use belongs in the database, not
  in environment variables.
- Ask in the issue before adding a dependency.

## Working with AI agents

Most code here is written with AI agents, and yours is welcome too.

- Point your agent at `AGENTS.md`. Claude Code picks it up through
  `CLAUDE.md`.
- You are responsible for what you submit. Read the diff, run the checks, and
  be ready to explain every change in review.
- Keep agent pull requests as small as human ones. A large generated pull
  request will be sent back to be split.

## Reporting a security problem

Email `security@mediaapp.pro` with a description and steps to reproduce.
Please do not disclose the problem publicly until a fix is released. You will
get a reply confirming receipt.

## Licensing of contributions

MediaApp is source-available under the
[PolyForm Shield License 1.0.0](./LICENSE.md). Before your first pull request
is merged, you will be asked to sign the
[Contributor License Agreement](./CLA.md). You keep ownership of your work. The agreement lets
the project keep the hosted service and the self-hosted edition on one
codebase and change the license in the future.

## Conduct

Be respectful and assume good intent. Critique the code, not the person.
Harassment or personal attacks lead to removal from the project.
