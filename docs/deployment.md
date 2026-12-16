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

This serves Sprout on port 8080. Put a reverse proxy that terminates TLS in front of it.

## Container images

Images are published to the GitHub Container Registry by the [Images workflow](../.github/workflows/images.yaml):

- `ghcr.io/zephrynis/sprout-web`
- `ghcr.io/zephrynis/sprout-api`

Every push to `main` publishes the tags `main` and `sha-<commit>`. A version tag such as `v0.1.0` publishes `0.1.0`, `0.1` and `latest`.
