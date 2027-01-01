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

Those for attachments use a temporary folder. With `SPROUT_S3_URL` and [the settings beside it](deployment.md#attachments) they use that bucket instead.

The API tests also check [sync](sync.md): after each request, the copy that a web app would have by then is compared with a new one. The web app only has a few tests, in `apps/web/test`, for sync, for the order and address of issue lists, for what happens when a code host refuses something, for when an old answer arrives after a change to an agent account, and for the log of an agent's run. The [CI workflow](../.github/workflows/ci.yaml) runs the typecheck, lint and all three sets of tests on every pull request.

Some runner tests start real containers, with stand-ins for Claude Code and the code host. `codex.test.ts` does the same as `claude.test.ts` with the real Codex. Without Docker it can use one that is installed: `SPROUT_TEST_CODEX=<path to codex>`. Those in `claude.test.ts` and `stages.test.ts` install the real Claude Code and give it dummy credentials and a stand-in for Anthropic's API. The latter also fetch from a server of their own and push to it, with real git. They all need Docker Engine 28 or newer, take a few minutes and remove what they started. Without Docker they are skipped, except in CI, where they fail.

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

`chart.test.ts` only needs `helm`, and runs in CI too. `kubernetes-pods.test.ts` needs nothing: it looks at which pods the runner asks for, and what it makes of those it finds, with a cluster that only exists in memory.

Current versions of kind enforce NetworkPolicy. The tests check that: whatever they find blocked, they also reach from a pod without limits.

## Signing in to Claude Code and Codex

[Agents](agents-design.md) can be [installed on Kubernetes](agents-kubernetes.md), but not with Compose yet. To work on them, build the images and start the runner next to an API that runs without containers:

```sh
cd apps/runner
docker build -t sprout-agents-gateway --target gateway .
docker build -t sprout-agents-claude --target claude .
docker build -t sprout-agents-codex --target codex .     # only for Codex
docker build -t sprout-agents-git --target git .
docker build -t sprout-agents-tools --target tools .
SPROUT_RUNNER_SECRET=<at least 32 characters> node src/index.ts   # on 127.0.0.1:3100
```

With `CODEX_IMAGE=sprout-agents-codex` the runner also offers Codex. Without it there is only Claude Code.

Set `SPROUT_RUNNER_URL=http://127.0.0.1:3100` and the same secret in `apps/api/.env`, and **Agents** appears in the account settings. With Docker Desktop on Windows, also set `DOCKER_SOCKET=//./pipe/dockerDesktopLinuxEngine` for the runner. Whoever has the secret can use every sign-in, and the runner controls Docker, so keep its port off the network.

The runner's limits can be changed with `RUN_MINUTES` (60), `SILENT_MINUTES` (10), `MAX_TURNS` (200), `AGENT_MEMORY_MB`, `AGENT_CPUS`, `TOOLS_MEMORY_MB` and `TOOLS_CPUS`. Commands can reach every public address, so code that the agent can read can be sent out. With `TOOLS_NETWORK=listed` they reach only what `TOOLS_HOSTS` lists, as `name:port` with commas in between, by default the npm registry. `PRIVATE_HOSTS` says which listed hosts may have a private address, and `BLOCKED_ADDRESSES` which public IPv4 addresses or ranges are out of reach all the same. This machine's own always are, unless the runner is in a container itself. For the API, `SPROUT_AGENTS_AT_ONCE` is how many runs there may be at once (2).

Signing in keeps a real credential in a Docker volume. **Disconnect** on the page removes it. `docker volume ls --filter label=sprout.agents` lists what is there. Every run that got as far as the runner leaves one small empty volume for good, which keeps it from ever starting again. Do not prune these (see [the design](agents-design.md#what-step-6-settled)).

## Project layout

```
apps/web                 React single-page app
  src/routes             File-based routes
  src/components         App components, one folder per feature; ui/ holds the shared ones (see its README)
  src/index.css          Theme: Tailwind setup and Sprout's changes to ui/foundation.css
  src/lib/api            client.ts calls the API; queries.ts wraps it in query hooks
  src/lib/shortcuts.ts   Every keyboard shortcut. The hints in menus and the list behind "?" come from here too
apps/api                 HTTP API
  src/routes             Endpoints: auth, teams, issues, statuses, labels, API tokens
  src/mcp.ts             MCP server at /api/mcp, built on those endpoints and, for starting agents, on agents/app-starts.ts
  src/routes/oauth.ts    OAuth sign-in for apps that connect to the MCP server
  src/routes/oidc.ts     Single sign-on through OpenID Connect providers
  src/routes/admin.ts    Installation-wide settings, for administrators
  src/secrets.ts         Encrypts secrets before they are stored
  src/outbound.ts        Guarded client for calling servers whose address someone entered
  src/connections/       Connections to outside services: registry.ts lists the providers, one file each
  src/attachments.ts     Files attached to comments, on disk or in an S3-compatible bucket
  src/issue-changes.ts   Comments and changes of status, by people, agents and merged pull requests, relations, and the rules for sub-issues
  src/mentions.ts        Finds who is mentioned in a text
  src/agents/            Starts runs, sees them through, publishes, handles what agents do on their issue, and calls the runner
  src/pulls/             Pull requests: sync, links, notifications, and acting.ts, which every action passes through
  src/test/code-host.ts  Stand-in GitHub, GitLab and Forgejo for the tests; pull-request-host.ts is its larger half
  src/db/schema.ts       Database tables
  drizzle/               SQL migrations, one folder each, applied automatically when the API starts
  src/seed.ts            Demo data for local development
apps/runner              Runs agents in containers. Signs people in, fetches, works and publishes (see agents-design.md)
  src/index.ts           Starts it with Docker; server.ts is what the API calls
  src/runner.ts          What every backend does
  src/input.ts           What it accepts, and the checks on it
  src/docker             The backend for Docker
  src/kubernetes         The backend for Kubernetes; its index.ts starts the runner in a cluster, set up by charts/sprout
  src/claude             How Claude Code signs in and out, and what is asked about the account
  src/codex              The same for Codex, and the settings that take its own tools away
  src/tools              The command server beside the code. For a review by Codex it only reads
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
corepack pnpm --filter @sprout/api db:generate --name add_due_date
docker compose restart api
```

This adds a folder named after the current time, with the SQL and a record of what it changed in the schema. Commit both. A migration does not have to be updated when others are merged first: each database applies those it lacks, whatever their order. The exception is two that change the same thing: CI refuses the second when it runs on top of the first. Then merge `main`, delete your own migration, which must not have been merged yet, and generate it again. Do not use `--fix-conflicts`, which also deletes the one that has been merged.

Read the [rules for schema changes](../CONTRIBUTING.md#changing-the-database) first: migrations must be additive, because installs upgrade themselves with them.

Two more commands, run inside the API container (`docker compose exec api ...`):

```sh
pnpm db:migrate   # apply migrations and exit, without starting the API
pnpm db:check     # confirm the database has every table and column the code expects
```

In development the API restarts whenever a file changes, and applies any new migration as it does. If you edit a migration or generate it again, the first version may already have been applied to your local database. Undo it there, or start with a new database.
