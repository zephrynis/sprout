# Sprout Helm chart

Deploys Sprout to Kubernetes: the web frontend, the API and, by default, a single-instance PostgreSQL.

## 1. Images

The repository's "Images" GitHub Actions workflow publishes both images to the GitHub Container Registry:

- `ghcr.io/zephrynis/sprout-web`
- `ghcr.io/zephrynis/sprout-api`

A git tag `v0.1.0` produces the image tag `0.1.0` (plus `0.1` and `latest`); every push to `main` produces `main` and `sha-<commit>`. The chart defaults to these repositories and to the tag matching its `appVersion`.

Packages on ghcr.io start out private. Either make the two packages public in their settings on GitHub, or give the cluster a pull secret and pass it as `imagePullSecrets`.

To use your own builds instead, build from the repository root and push anywhere your cluster can pull from:

```sh
docker build --target web-prod -t registry.example.com/sprout-web:0.1.0 .
docker build --target api-prod -t registry.example.com/sprout-api:0.1.0 .
```

then set `web.image.repository` and `api.image.repository` to match.

## 2. Install

```sh
helm install sprout charts/sprout --namespace sprout --create-namespace
```

Add `--set web.image.tag=main --set api.image.tag=main` to run the latest build of `main` instead of a release.

The notes printed after installing explain how to reach it. Without an ingress:

```sh
kubectl -n sprout port-forward svc/sprout-web 8080:80   # then open http://localhost:8080
```

## Exposing it

Sprout's session cookie is marked Secure, so **sign-in only works over HTTPS** (localhost is the one exception). Enable the ingress with TLS:

```yaml
ingress:
  enabled: true
  className: nginx
  host: sprout.example.com
  annotations:
    cert-manager.io/cluster-issuer: letsencrypt
  tls:
    - secretName: sprout-tls
      hosts: [sprout.example.com]
```

All traffic goes to the web pods, which forward `/api` to the API, so the browser sees a single origin.

## Database

**Bundled (default).** One PostgreSQL pod with a persistent volume. The password is generated on first install, stored in the release's Secret and reused on upgrades. Uninstalling keeps the volume; delete the `data-<release>-postgresql-0` claim to remove the data. There are no backups or replication: use it for small installs and trials.

**External.** Point the API at a database you run yourself:

```yaml
postgresql:
  enabled: false
externalDatabase:
  existingSecret: sprout-db        # a Secret with the key `database-url`
  # or, simpler but stored in your values: url: postgres://user:password@host:5432/sprout
```

The API creates and updates its tables itself when it starts, so the database only needs to exist and be empty.

## Encryption key

Sprout encrypts the secrets it stores, such as single sign-on client secrets, if you give it a key. The [deployment guide](../../docs/deployment.md#encryption-key) explains what it protects, how to change it and why to back it up. Create a Secret and point the chart at it:

```sh
kubectl -n sprout create secret generic sprout-encryption --from-literal=secret-key="$(openssl rand -base64 32)"
```

```yaml
encryption:
  existingSecret: sprout-encryption
```

To change the key, put the old one in the same Secret as `secret-key-previous` and the new one in `secret-key`, then restart the API: `kubectl -n sprout rollout restart deploy/sprout-api`. Pods only read the Secret when they start.

Setting `encryption.key` (and `encryption.previousKey`) works too, but keeps the key in your values.

## Values

| Key | Default | Purpose |
| --- | --- | --- |
| `web.image.repository`, `web.image.tag` | `ghcr.io/zephrynis/sprout-web`, chart `appVersion` | Web image |
| `api.image.repository`, `api.image.tag` | `ghcr.io/zephrynis/sprout-api`, chart `appVersion` | API image |
| `imagePullSecrets` | `[]` | Secrets for a private registry |
| `web.replicaCount` | `1` | Web pods; safe to raise |
| `api.replicaCount` | `1` | API pods; safe to raise |
| `api.extraEnv` | `[]` | Extra environment variables for the API |
| `web.resources`, `api.resources`, `postgresql.resources` | `{}` | CPU and memory requests and limits |
| `web.service.type`, `web.service.port` | `ClusterIP`, `80` | How the web service is exposed |
| `ingress.*` | disabled | Ingress host, class, annotations and TLS |
| `publicUrl` | from the ingress host | The address people open Sprout at; set it when TLS is terminated outside this chart's ingress. Used for MCP sign-in links and for signing in to GitHub, GitLab and Forgejo |
| `encryption.key`, `.previousKey` | empty | Key that encrypts stored secrets, and the old one while changing it |
| `encryption.existingSecret`, `.existingSecretKey`, `.existingSecretPreviousKey` | empty, `secret-key`, `secret-key-previous` | Read those keys from a Secret you manage |
| `postgresql.enabled` | `true` | Run the bundled database |
| `postgresql.auth.username`, `.database`, `.password` | `sprout`, `sprout`, generated | Bundled database credentials |
| `postgresql.persistence.size`, `.storageClass` | `8Gi`, cluster default | Bundled database volume |
| `externalDatabase.url`, `.existingSecret`, `.existingSecretKey` | empty, empty, `database-url` | External database connection |

See `values.yaml` for the full list, including node selectors, tolerations and affinity for each component.

## Things to know

- **Upgrades and migrations.** The API applies database migrations as it starts, taking a database lock so that several API pods starting together take turns. Upgrading is therefore just rolling out the new image. To run migrations as a separate step instead, run `node src/db/migrate.ts` in the API image before the rollout.
- **Changing the bundled database password** after the first install does not change it inside PostgreSQL, which only reads it when the data directory is created. Change it in the database first, then in the values.
- **Demo data.** `kubectl -n sprout exec deploy/sprout-api -- node src/seed.ts` adds the demo workspace.
- **Pods run without root**, with a read-only filesystem and no service account token.

## Checking changes to the chart

```sh
helm lint charts/sprout
helm template sprout charts/sprout | kubeconform -strict -summary -
```
