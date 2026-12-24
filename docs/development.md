# Development

How to run Sprout locally and work on it. For deploying it, see [deployment](deployment.md).

## With containers

`docker compose up --build` starts the web app on http://localhost:5173 along with the API and Postgres, all with hot reload: the repository is mounted into the containers, so edits to the web app and the API take effect immediately.

```sh
docker compose exec api pnpm db:seed   # optional: adds a demo workspace and prints its sign-in
docker compose logs -f api             # API output
docker compose down                    # stop; the database is kept
docker compose down -v                 # stop and delete the database and installed dependencies
```

After changing dependencies, run `docker compose down -v` before the next `up --build`, so the containers drop their old `node_modules`. That also deletes the database, so seed again.

## Without containers

You need Node 24, pnpm (through Corepack) and a Postgres database.

```sh
corepack pnpm install
cp apps/api/.env.example apps/api/.env                        # then edit DATABASE_URL
(cd apps/api && node --env-file=.env --watch src/index.ts)    # API on :3000
corepack pnpm dev                                             # web on :5173, proxies /api to :3000
```

## Checks

```sh
pnpm typecheck   # every package
pnpm lint        # web app
pnpm build       # production build of the web app
pnpm test        # API, runner and web tests; the API ones need DATABASE_URL
```

The API tests run against a separate `<database>_test` database, which they create on first use and empty on every run, so they never touch your development data. With the containers running:

```sh
docker compose exec api pnpm test
```

The web app only has a few tests, in `apps/web/test`, for the order and address of issue lists, for what happens when a code host refuses something, and for when an old answer arrives after a change to an agent account. The [CI workflow](../.github/workflows/ci.yaml) runs the typecheck, lint and all three sets of tests on every pull request.

Some runner tests start real containers, with stand-ins for Claude Code and the code host. Those in `claude.test.ts` install the real Claude Code and give it dummy credentials and a stand-in for Anthropic's API. They all need Docker Engine 28 or newer, take a few minutes and remove what they started. Without Docker they are skipped, except in CI, where they fail.

### Tests with Kubernetes

`kubernetes.test.ts`, `kubernetes-isolation.test.ts` and `kubernetes-chart.test.ts` need a throwaway cluster made with [kind](https://kind.sigs.k8s.io), and `kubectl` and `helm`. They are skipped unless `SPROUT_TEST_KUBECONFIG` names its kubeconfig file. They read no other one, and refuse a cluster that is not kind's on this machine. The namespaces and images they make are removed at the end, but not after a crash. The cluster has to limit the processes of each pod to 1024, which kind does not do by itself.

```sh
cat > /tmp/sprout-test.yaml <<'END'
kind: Cluster
apiVersion: kind.x-k8s.io/v1alpha4
kubeadmConfigPatches:
  - |
    kind: KubeletConfiguration
    podPidsLimit: 1024
END
kind create cluster --name sprout-test --kubeconfig /tmp/sprout-test.kubeconfig --config /tmp/sprout-test.yaml
cd apps/runner
SPROUT_TEST_KUBECONFIG=/tmp/sprout-test.kubeconfig node --test --test-concurrency=1 "src/test/kubernetes*.test.ts"
kind delete cluster --name sprout-test --kubeconfig /tmp/sprout-test.kubeconfig
```

`chart.test.ts` only needs `helm`, and runs in CI too.

Current versions of kind enforce NetworkPolicy. The tests check that: whatever they find blocked, they also reach from a pod without limits.

## Signing in to Claude Code

There is no supported way to install [agents](agents-design.md) yet. To work on the sign-in, build the two images and start the runner next to an API that runs without containers:

```sh
cd apps/runner
docker build -t sprout-agents-gateway --target gateway .
docker build -t sprout-agents-claude --target claude .
SPROUT_RUNNER_SECRET=<at least 32 characters> node src/index.ts   # on 127.0.0.1:3100
```

Set `SPROUT_RUNNER_URL=http://127.0.0.1:3100` and the same secret in `apps/api/.env`, and **Agents** appears in the account settings. With Docker Desktop on Windows, also set `DOCKER_SOCKET=//./pipe/dockerDesktopLinuxEngine` for the runner. Whoever has the secret can use every sign-in, and the runner controls Docker, so keep its port off the network.

Signing in keeps a real credential in a Docker volume. **Disconnect** on the page removes it. `docker volume ls --filter label=sprout.agents` lists what is there.

## Project layout

```
apps/web                 React single-page app
  src/routes             File-based routes
  src/components         App components, one folder per feature; ui/ holds the shared ones (see its README)
  src/index.css          Theme: Tailwind setup and Sprout's changes to ui/foundation.css
  src/lib/api            client.ts calls the API; queries.ts wraps it in query hooks
apps/api                 HTTP API
  src/routes             Endpoints: auth, teams, issues, reference lists, API tokens
  src/mcp.ts             MCP server at /api/mcp, built on those endpoints
  src/routes/oauth.ts    OAuth sign-in for apps that connect to the MCP server
  src/routes/oidc.ts     Single sign-on through OpenID Connect providers
  src/routes/admin.ts    Installation-wide settings, for administrators
  src/secrets.ts         Encrypts secrets before they are stored
  src/outbound.ts        Guarded client for calling servers whose address someone entered
  src/connections/       Connections to outside services: registry.ts lists the providers, one file each
  src/agents/            Calls the runner
  src/pulls/             Pull requests: sync, links, notifications, and acting.ts, which every action passes through
  src/test/code-host.ts  Stand-in GitHub, GitLab and Forgejo for the tests; pull-request-host.ts is its larger half
  src/db/schema.ts       Database tables
  drizzle/               SQL migrations, applied automatically when the API starts
  src/seed.ts            Demo data for local development
apps/runner              Runs agents in containers. So far it only signs people in (see agents-design.md)
  src/index.ts           Starts it with Docker; server.ts is what the API calls
  src/runner.ts          What every backend does
  src/input.ts           What it accepts, and the checks on it
  src/docker             The backend for Docker
  src/kubernetes         The backend for Kubernetes; its index.ts starts the runner in a cluster, set up by charts/sprout
  src/claude             How Claude Code signs in and out, and what is asked about the account
  src/gateway            The containers' only way out, and the test that this is so. Runs in its own image
  src/fake.ts            Stand-in that only exists in memory, for tests
  src/test/contract.ts   Tests that every backend must pass
  src/test/isolation.test.ts  What a hostile repository can reach; kubernetes-isolation.test.ts asks the same in a cluster
  src/test/claude.test.ts     The real Claude Code: its sign-in, and whether its file tools stay in their folder
charts/sprout            Helm chart
Dockerfile               One file with a build stage per service and environment
compose.yaml             Development stack
compose.prod.yaml        Production stack
```

## Changing the database

Edit `apps/api/src/db/schema.ts`, then generate a migration and restart the API to apply it:

```sh
corepack pnpm --filter @sprout/api db:generate
docker compose restart api
```

Read the [rules for schema changes](../CONTRIBUTING.md#changing-the-database) first: migrations must be additive, because installs upgrade themselves with them.

Two more commands, run inside the API container (`docker compose exec api ...`):

```sh
pnpm db:migrate   # apply migrations and exit, without starting the API
pnpm db:check     # confirm the database has every table and column the code expects
```

In development the API restarts whenever a file changes, and applies any new migration as it does. If you edit a migration file after generating it, the first version may already have been applied to your local database.
