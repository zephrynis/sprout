<div align="center">
  <img src="apps/web/public/favicon.svg" alt="" width="72" height="72" />
  <h1>Sprout</h1>
  <p><strong>The open-source project manager that doesn't have a paywall.</strong></p>
  <p>Issues, teams and code review in one fast app that you host yourself.</p>

  <p>
    <a href="https://github.com/zephrynis/sprout/actions/workflows/images.yaml"><img src="https://github.com/zephrynis/sprout/actions/workflows/images.yaml/badge.svg" alt="Images workflow status" /></a>
  </p>

  <p>
    <a href="#quick-start">Quick start</a> ·
    <a href="#features">Features</a> ·
    <a href="#deployment">Deployment</a> ·
    <a href="#development">Development</a> ·
    <a href="TODO.md">Roadmap</a>
  </p>
</div>

<p align="center">
  <img src="docs/screenshots/issues.jpg" alt="A team's issues in Sprout, grouped by status" width="100%" />
</p>

> [!NOTE]
> Sprout is in early development. Sign-in, teams and issues work end to end and are saved in Postgres. The inbox and pull request review screens are a working preview on sample data, not yet connected to real notifications or a git host. See the [roadmap](TODO.md) for exactly what is and isn't built.

## Features

**Working today**

- **Issues** — create, edit and track issues with status, priority, assignee, deadline, labels and project.
- **Teams** — organise work by team, each with its own issue list and issue keys such as `ENG-142`.
- **Activity and discussion** — every issue has a timeline of changes, with comments and threaded replies.
- **Accounts and workspaces** — sign up, sign in and work in a private workspace.
- **Self-hosted** — runs with Docker Compose or on Kubernetes with the included Helm chart.

**In preview** (interface built, running on sample data)

- **Inbox** — one place for assignments, mentions, comments and review requests, with filters and unread tracking.
- **Pull request review** — an overview with checks, reviewers and activity; a guided walkthrough of the change; and a per-file diff with reviewed markers and file comments.

<p align="center">
  <img src="docs/screenshots/pull-request.jpg" alt="The pull request review screen in Sprout's inbox" width="100%" />
</p>

**Planned**

Projects, docs, triage, notifications, a git host integration and more. The [roadmap](TODO.md) tracks all of it.

## Quick start

You need Docker with Compose (or Podman with `podman-compose`).

```sh
git clone https://github.com/zephrynis/sprout.git
cd sprout
docker compose up --build              # web, API and Postgres
docker compose exec api pnpm db:seed   # optional: adds a demo workspace
```

Open http://localhost:5173. Create an account from the sign-up page, or use the demo sign-in that the seed command prints.

## Deployment

| Method | Guide |
| --- | --- |
| Docker Compose | [Below](#docker-compose) |
| Kubernetes (Helm) | [`charts/sprout`](charts/sprout/README.md) |

Sprout's session cookie is marked Secure, so **serve it over HTTPS**. Sign-in will not work over plain HTTP anywhere except localhost.

### Docker Compose

```sh
POSTGRES_PASSWORD=<choose one> docker compose -f compose.prod.yaml up --build -d
```

This serves Sprout on port 8080. Put a reverse proxy that terminates TLS in front of it.

### Container images

Images are published to the GitHub Container Registry by the [Images workflow](.github/workflows/images.yaml):

- `ghcr.io/zephrynis/sprout-web`
- `ghcr.io/zephrynis/sprout-api`

Every push to `main` publishes the tags `main` and `sha-<commit>`. A version tag such as `v0.1.0` publishes `0.1.0`, `0.1` and `latest`.

## Development

### With containers

`docker compose up --build` runs everything with hot reload: the repository is mounted into the containers, so edits to the web app and the API take effect immediately.

```sh
docker compose logs -f api   # API output
docker compose down          # stop; the database is kept
docker compose down -v       # stop and delete the database and installed dependencies
```

After changing dependencies, run `docker compose down -v` before the next `up --build`, so the containers drop their old `node_modules`. That also deletes the database, so seed again.

### Without containers

You need Node 24, pnpm (through Corepack) and a Postgres database.

```sh
corepack pnpm install
cp apps/api/.env.example apps/api/.env                        # then edit DATABASE_URL
(cd apps/api && node --env-file=.env --watch src/index.ts)    # API on :3000
corepack pnpm dev                                             # web on :5173, proxies /api to :3000
```

### Checks

```sh
pnpm typecheck   # both packages
pnpm lint        # web app
pnpm build       # production build of the web app
```

There are no automated tests yet.

### Project layout

```
apps/web                 React single-page app
  src/routes             File-based routes
  src/components         App components; ui/ holds the shadcn/ui primitives
  src/lib/api            client.ts calls the API; queries.ts wraps it in query hooks
apps/api                 HTTP API
  src/routes             Endpoints: auth, teams, issues, reference lists
  src/db/schema.ts       Database tables
  drizzle/               SQL migrations, applied automatically when the API starts
  src/seed.ts            Demo data for local development
charts/sprout            Helm chart
Dockerfile               One file with a build stage per service and environment
compose.yaml             Development stack
compose.prod.yaml        Production stack
```

### Changing the database

Edit `apps/api/src/db/schema.ts`, then generate a migration and restart the API to apply it:

```sh
corepack pnpm --filter @sprout/api db:generate
docker compose restart api
```

## Built with

| Area | Technology |
| --- | --- |
| Web app | React, TypeScript, Vite, TanStack Router and Query, Tailwind CSS, shadcn/ui |
| API | Hono on Node.js, TypeScript, Zod |
| Database | PostgreSQL with Drizzle ORM |
| Deployment | Docker, Caddy, Helm |

## API

All endpoints are under `/api` and speak JSON. Errors look like `{ "error": { "code", "message" } }`. Everything except `/api/auth/*` and `/api/health` needs the session cookie that sign-in sets.

| Method and path | Purpose |
| --- | --- |
| `POST /auth/sign-up` | Create an account and its workspace; signs in |
| `POST /auth/sign-in`, `POST /auth/sign-out` | Start and end a session |
| `GET /auth/session` | The signed-in user and workspace |
| `GET /teams`, `POST /teams`, `POST /teams/:id/join` | List, create and join teams |
| `GET /members`, `GET /labels`, `GET /projects` | Options for issue properties |
| `GET /issues?teamId=` | List issues, optionally for one team |
| `POST /issues` | Create an issue |
| `GET /issues/:key`, `PATCH /issues/:key` | Read and change one issue |
| `POST /issues/:key/comments` | Add a comment, or a reply with `parentId` |

## Roadmap

[`TODO.md`](TODO.md) lists every page and backend feature as built, partly built or not started, along with the known gaps in what exists.

## Contributing

Contributions are welcome. For anything larger than a small fix, please open an issue first to discuss the change.

1. Fork the repository and create a branch for your change.
2. Follow the [development](#development) setup.
3. Make sure `pnpm typecheck` and `pnpm lint` pass.
4. Open a pull request that explains what changed and why.

## Security

Please do not report security problems in public issues. Use GitHub's private vulnerability reporting on this repository (Security tab, then "Report a vulnerability") so the problem can be fixed before it is disclosed.

## License

No license has been chosen yet. Until one is added, the code is not licensed for reuse.
