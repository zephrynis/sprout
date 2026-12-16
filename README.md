# Sprout

A project management app in the style of an issue tracker.

Sign-in, teams and issues are backed by a real API and database. The inbox and pull request views still run on placeholder data in the browser. See `TODO.md` for what is built and what is left.

## Running

With Docker Compose (or `podman-compose`):

```sh
docker compose up --build              # web, API and Postgres; open http://localhost:5173
docker compose exec api pnpm db:seed   # first run only: adds a demo workspace
```

The seed prints the demo sign-in. You can also create your own account from the sign-up page; a new workspace starts empty.

Useful while developing:

```sh
docker compose logs -f api             # API output
docker compose down                    # stop; the database is kept
docker compose down -v                 # stop and delete the database (and installed dependencies)
```

After changing dependencies, run `docker compose down -v` before the next `up --build`, so the containers drop their old `node_modules` volumes. That also deletes the database, so seed again.

### Production

```sh
POSTGRES_PASSWORD=<choose one> docker compose -f compose.prod.yaml up --build -d   # http://localhost:8080
```

Put it behind HTTPS: the session cookie is marked Secure, so sign-in only works over HTTPS (or on localhost).

### Kubernetes

A Helm chart lives in `charts/sprout`; its README covers installing.

### Published images

The "Images" workflow (`.github/workflows/images.yaml`) builds both images on every push and pull request, and publishes them to `ghcr.io/zephrynis/sprout-web` and `ghcr.io/zephrynis/sprout-api` from `main` and from version tags. To cut a release:

```sh
git tag v0.1.0 && git push origin v0.1.0   # publishes the tags 0.1.0, 0.1 and latest
```

### Without containers

You need Node 24, pnpm (via Corepack) and a Postgres database.

```sh
corepack pnpm install
cp apps/api/.env.example apps/api/.env                                    # then edit DATABASE_URL
(cd apps/api && node --env-file=.env --watch src/index.ts)                # API on :3000
corepack pnpm dev                                                         # web on :5173, proxies /api to :3000
```

Other scripts: `pnpm build`, `pnpm typecheck` (both packages), `pnpm lint`.

## Layout

```
apps/web                 React single-page app (Vite, TypeScript)
  src/routes             File-based routes (TanStack Router)
  src/components         App components; ui/ holds the shadcn/ui primitives
  src/lib/api            client.ts calls the API; queries.ts wraps it in query hooks
apps/api                 HTTP API (Hono on Node, TypeScript run directly by Node)
  src/routes             Endpoints: auth, teams, issues, reference lists
  src/db/schema.ts       Database tables (Drizzle ORM)
  drizzle/               SQL migrations, applied automatically when the API starts
  src/seed.ts            Demo data for local development
Dockerfile               One file with a build stage per service and environment
charts/sprout            Helm chart for deploying to Kubernetes
.github/workflows        CI: builds and publishes the container images
compose.yaml             Development stack
compose.prod.yaml        Production stack (Caddy serves the web app and forwards /api)
```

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

### Changing the database

Edit `apps/api/src/db/schema.ts`, then generate a migration and restart the API to apply it:

```sh
corepack pnpm --filter @sprout/api db:generate
docker compose restart api
```
