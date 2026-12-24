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

This serves Sprout on port 8080. Put a reverse proxy that terminates TLS in front of it.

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

Run the new version. The API applies any database migrations as it starts, before it accepts requests, and several API instances starting together take turns. Migrations only ever add to the database, so the previous version keeps working while the new one rolls out. There is nothing to run by hand.

Take a database backup before upgrading: a migration cannot be undone by starting the old version again.

To apply migrations as their own step, run `node src/db/migrate.ts` in the API image. `node src/db/check.ts` confirms the database matches the code.

## Rate limits and visitor addresses

Sign-in is limited per account and per visitor address, to stop password guessing. For this, and for the sessions list in account settings, the API needs each visitor's real address:

- The bundled web container sends a strict Content Security Policy, so a proxy that adds scripts to pages, such as for analytics, will find them blocked.
- The bundled web container (Caddy) trusts `X-Forwarded-For` from private network addresses, so an ingress or proxy in front of it must set that header, as most do by default.
- If every visitor appears to come from the same address, the proxy in front is not passing the header on. Sign-in still works, since the per-address limits are generous, but the sessions list will show the proxy's address.
- Limits are counted in memory by each API instance, so with several instances the effective limit is that many times higher.

## Container images

Images are published to the GitHub Container Registry by the [Images workflow](../.github/workflows/images.yaml):

- `ghcr.io/zephrynis/sprout-web`
- `ghcr.io/zephrynis/sprout-api`
- `ghcr.io/zephrynis/sprout-runner`, `sprout-agents-gateway`, `sprout-agents-git` and `sprout-agents-tools`, which only [agents on Kubernetes](agents-kubernetes.md) need. The image with Claude Code is not published: you build it.

Every push to `main` publishes the tags `main` and `sha-<commit>`. A version tag such as `v0.1.0` publishes `0.1.0`, `0.1` and `latest`.
