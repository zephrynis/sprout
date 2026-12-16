# Deployment

| Method | Guide |
| --- | --- |
| Docker Compose | [Below](#docker-compose) |
| Kubernetes (Helm) | [`charts/sprout`](../charts/sprout/README.md) |

Sprout's session cookie is marked Secure, so **serve it over HTTPS**. Sign-in will not work over plain HTTP anywhere except localhost.

## Docker Compose

```sh
POSTGRES_PASSWORD=<choose one> docker compose -f compose.prod.yaml up --build -d
```

If a proxy in front of Sprout terminates TLS, also set `PUBLIC_URL` to the address people open Sprout at, for example `PUBLIC_URL=https://sprout.example.com`. Apps connecting to the [MCP server](mcp.md) are sent there to sign in.

This serves Sprout on port 8080. Put a reverse proxy that terminates TLS in front of it.

## Upgrading

Run the new version. The API applies any database migrations as it starts, before it accepts requests, and several API instances starting together take turns. Migrations only ever add to the database, so the previous version keeps working while the new one rolls out. There is nothing to run by hand.

Take a database backup before upgrading: a migration cannot be undone by starting the old version again.

To apply migrations as their own step, run `node src/db/migrate.ts` in the API image. `node src/db/check.ts` confirms the database matches the code.

## Rate limits and visitor addresses

Sign-in is limited per account and per visitor address, to stop password guessing. For this, and for the sessions list in account settings, the API needs each visitor's real address:

- The bundled web container (Caddy) trusts `X-Forwarded-For` from private network addresses, so an ingress or proxy in front of it must set that header, as most do by default.
- If every visitor appears to come from the same address, the proxy in front is not passing the header on. Sign-in still works, since the per-address limits are generous, but the sessions list will show the proxy's address.
- Limits are counted in memory by each API instance, so with several instances the effective limit is that many times higher.

## Container images

Images are published to the GitHub Container Registry by the [Images workflow](../.github/workflows/images.yaml):

- `ghcr.io/zephrynis/sprout-web`
- `ghcr.io/zephrynis/sprout-api`

Every push to `main` publishes the tags `main` and `sha-<commit>`. A version tag such as `v0.1.0` publishes `0.1.0`, `0.1` and `latest`.
