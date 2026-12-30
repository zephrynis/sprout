# Deployment

| Method | Guide |
| --- | --- |
| Docker Compose | [Below](#docker-compose) |
| Kubernetes (Helm) | [`charts/sprout`](../charts/sprout/README.md) |
| Agents, with the Helm chart | [agents-kubernetes.md](agents-kubernetes.md) |

Sprout's session cookie is marked Secure, so **serve it over HTTPS**. Sign-in will not work over plain HTTP anywhere except localhost.

## Docker Compose

```sh
POSTGRES_PASSWORD=<choose one> docker compose -f compose.prod.yaml up --build -d
```

If a proxy in front of Sprout terminates TLS, also set `PUBLIC_URL` to the address people open Sprout at, for example `PUBLIC_URL=https://sprout.example.com`. Apps connecting to the [MCP server](mcp.md) are sent there to sign in, and signing in to [GitHub, GitLab or Forgejo](integrations.md) needs it in every production setup.

This serves Sprout on port 8080. Put a reverse proxy that terminates TLS in front of it. It should not buffer `/api/sync/stream`, which tells open pages what changed; nginx needs no setting for that.

After restoring a backup of the database, run `docker compose -f compose.prod.yaml exec api node src/db/restored.ts` once, so that browsers read [their copy](sync.md#running-it) anew.

## Attachments

Files attached to comments, and pictures, videos and files within a text, are kept outside the database, in one of two places. Each can be at most 25 MB, so a proxy in front of Sprout has to let requests of that size through.

**On disk (default).** The API writes them to `/data` in its container, which `compose.prod.yaml` puts on the volume `attachments`. If you use the published images with a Compose file of your own, mount a volume there. A folder of the host has to be writable by user 1000. Back it up together with the database.

**In an S3-compatible bucket**, such as on AWS, Cloudflare R2 or MinIO. Set these for the API, for example in the `.env` file next to `compose.prod.yaml`:

| Variable | Value |
| --- | --- |
| `SPROUT_S3_URL` | The address of the bucket itself, ending in a slash, e.g. `https://s3.eu-central-1.amazonaws.com/my-bucket/` or `http://minio:9000/my-bucket/` |
| `SPROUT_S3_ACCESS_KEY_ID`, `SPROUT_S3_SECRET_ACCESS_KEY` | A key that may read, write and delete objects in it |
| `SPROUT_S3_REGION` | Only if the service needs one that cannot be told from the address of AWS or R2. Otherwise `us-east-1` |
| `SPROUT_S3_DIRECT` | `true` lets browsers exchange files with the bucket themselves; see below |

Keep the bucket private. Switching from one place to the other does not move files that are already there. Each file is named by its ID, without folders, so they can be copied over as they are.

### Without the detour through Sprout

By default files pass through the API on their way to and from the bucket, so browsers never need to reach it. With `SPROUT_S3_DIRECT=true` the API still checks who may do what, but then hands the browser a signed address in the bucket that works for five minutes, or for six hours if it is to watch a video. Until then, whoever uploaded a file can still replace it with another of the same size. That saves the traffic, and needs three things:

- Browsers have to reach `SPROUT_S3_URL`, over HTTPS.
- The web container needs `SPROUT_S3_URL` too, or its Content Security Policy blocks uploads. `compose.prod.yaml` passes it on.
- The bucket has to accept uploads from the address people open Sprout at. On AWS and R2 that is a CORS rule:

```json
[{ "AllowedOrigins": ["https://sprout.example.com"], "AllowedMethods": ["PUT"], "AllowedHeaders": ["content-type"] }]
```

## Encryption key

Sprout encrypts the secrets it stores with a key you provide, so that a copy of the database does not reveal them. These are the tokens and app secrets of [integrations](integrations.md), and the client secrets of [single sign-on](admin.md#single-sign-on-openid-connect) providers.

Create a key and set it as `SPROUT_SECRET_KEY` for the API, for example in the `.env` file next to `compose.prod.yaml`:

```sh
openssl rand -base64 32
```

- **Without a key, Sprout still runs**, but integrations are off, and single sign-on secrets are stored unencrypted.
- **Existing secrets are encrypted** the next time the API starts. You do not need to enter them again.
- **Back the key up separately from the database.** Together they reveal the secrets, and if the key is lost, what it encrypted cannot be read: people have to connect their services again.
- A key that is not 32 bytes in base64 stops the API from starting, with a message saying so.

This protects database copies and backups. It does not protect against someone who controls the running API, which has to be able to decrypt.

> **In this release, the unencrypted client secret is still stored beside the encrypted one**, because the previous version of Sprout reads it while an upgrade is under way. A later release will remove it. Until then, protect database backups as before.

### Changing the key

1. Move the current value to `SPROUT_SECRET_KEY_PREVIOUS` and set a new `SPROUT_SECRET_KEY`.
2. Restart the API. It encrypts everything again with the new key as it starts.
3. Once every API instance has restarted and its log (or **Admin settings → Integrations**) says so, remove `SPROUT_SECRET_KEY_PREVIOUS`.

Keep the old key for as long as you keep database backups made with it.

## Upgrading

Read the notes of every [release](https://github.com/zephrynis/sprout/releases) since yours, then run the new version. The API applies any database migrations as it starts, before it accepts requests, and several API instances starting together take turns. Migrations only ever add to the database, so the previous version keeps working while the new one rolls out. There is nothing to run by hand.

> **This release needs every account to have a username**, and the API does not start while one has none. Before upgrading, find them with `select email from users where username is null` and give each one, in their profile or in the database. The previous version cannot create accounts once the new one has started.

Take a database backup before upgrading: a migration cannot be undone by starting the old version again.

To apply migrations as their own step, run `node src/db/migrate.ts` in the API image. `node src/db/check.ts` confirms the database matches the code.

## Rate limits and visitor addresses

Sign-in is limited per account and per visitor address, to stop password guessing. For this, and for the sessions list in account settings, the API needs each visitor's real address:

- The bundled web container sends a strict Content Security Policy, so a proxy that adds scripts to pages, such as for analytics, will find them blocked.
- Themes other than the bundled ones come from [Open VSX](https://open-vsx.org). Browsers ask it directly, but only after the person has allowed it. From then on, that browser does so whenever the Appearance settings are opened. If they cannot reach it, everything else still works.
- The bundled web container (Caddy) trusts `X-Forwarded-For` from private network addresses, so an ingress or proxy in front of it must set that header, as most do by default.
- If every visitor appears to come from the same address, the proxy in front is not passing the header on. Sign-in still works, since the per-address limits are generous, but the sessions list will show the proxy's address.
- Limits are counted in memory by each API instance, so with several instances the effective limit is that many times higher.

## Container images

Images are published to the GitHub Container Registry by the [Images workflow](../.github/workflows/images.yaml):

- `ghcr.io/zephrynis/sprout-web`
- `ghcr.io/zephrynis/sprout-api`
- `ghcr.io/zephrynis/sprout-runner`, `sprout-agents-gateway`, `sprout-agents-git` and `sprout-agents-tools`, which only [agents on Kubernetes](agents-kubernetes.md) need. The image with Claude Code is not published: you build it.

Every push to `main` publishes the tags `main` and `sha-<commit>`. A version tag such as `v0.1.0` publishes `0.1.0`, `0.1` and `latest`, and then a [release](https://github.com/zephrynis/sprout/releases) with notes on what changed.
