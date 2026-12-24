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

## Agents

**Off by default, and not finished.** With `agents.enabled` people can sign in to Claude Code from their account settings. The runner can also work on issues where a workspace owner allows it. Publishing remains switched off pending the [provider trial](../../docs/agents-publishing.md#the-provider-trial). What it is meant to become, and what it protects against, is in the [design](../../docs/agents-design.md).

You need:

- **A network plugin that enforces NetworkPolicy**, such as Calico, Cilium or kube-router. Many clusters accept these policies and ignore them. The runner tests this before anything starts, and each pod waits until its limits work. If they don't, nothing starts and the runner's log says why.
- **A limit on the processes of each pod.** Set `podPidsLimit` to 4096 or less in the kubelet configuration of every node that runs agents. Many clusters have none. The runner tries it out on one node before anything starts, so make sure that the others have it too. `agents.pods.allowSharedProcessLimit` does without: repository code is then held to 1024 processes for all runs on a node together, and one run can keep the others from working.
- **An image with Claude Code**, which Sprout does not publish. Build it, and push it where your cluster can pull it:

  ```sh
  docker build --target claude -t registry.example.com/sprout-claude:2.1.357 apps/runner
  ```

- **The runner, Git, tools and gateway images.** They are not published yet either:

  ```sh
  docker build --target runner-prod -t registry.example.com/sprout-runner:0.1.0 .
  docker build --target git -t registry.example.com/sprout-agents-git:0.1.0 apps/runner
  docker build --target tools -t registry.example.com/sprout-agents-tools:0.1.0 apps/runner
  docker build --target gateway -t registry.example.com/sprout-agents-gateway:0.1.0 apps/runner
  ```

```yaml
agents:
  enabled: true
  claudeImage: registry.example.com/sprout-claude:2.1.357
  runner:
    image: { repository: registry.example.com/sprout-runner, tag: 0.1.0 }
  gitImage: { repository: registry.example.com/sprout-agents-git, tag: 0.1.0 }
  toolsImage: { repository: registry.example.com/sprout-agents-tools, tag: 0.1.0 }
  gateway:
    image: { repository: registry.example.com/sprout-agents-gateway, tag: 0.1.0 }
```

Pull secrets named in `imagePullSecrets` have to exist in the agents' namespace as well.

**What it adds.** A namespace, `<release namespace>-agents`, with the runner, one pod for each part of a run, and a small one named `…-control`. That is what new pods test their network limits with, so while it is down nothing new starts. Keep everything else out of it: whoever can create pods there can use every volume and Secret in it, and the runner can. It has a Role in that namespace and nothing outside it. The API still has no access to the cluster.

**Sign-ins are kept unencrypted** in a volume for each person. Whoever can read those volumes, or create pods in that namespace, can use them. Leave them out of backups. **Disconnect** in the account settings deletes one, and tells Anthropic.

**Turning agents off, or uninstalling**, takes away the runner but not the pods of runs. They go on until their time is up, without a way out through the gateway. So the namespace stays, and in it the NetworkPolicy `…-runner-default` that shuts every pod in. Don't delete that policy while there are pods. Turning agents on again in the same release picks both up. To remove everything, with all sign-ins and without telling Anthropic, end the pods first:

```sh
kubectl -n <release namespace>-agents delete pods --all
kubectl delete namespace <release namespace>-agents
```

**Storage.** A run uses one work claim and three claims of the configured clean size (clean copies, submissions and checked packs). Pods that share them use ReadWriteOnce storage and go to the same node. If your storage exists on one node or in one zone only, set `agents.pods.nodeSelector` to keep everything there, or a run can need two volumes that are apart.

**Memory.** A command that uses up the memory of its pod ends the whole run, but no other.

**The API reaches the runner over plain HTTP** inside the cluster, with a shared secret. If others can read the traffic between your nodes, turn on your network plugin's encryption.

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
| `agents.enabled` | `false` | Install the runner. See [Agents](#agents) |
| `agents.claudeImage` | empty | Your image with Claude Code. Required for agents |
| `agents.namespace.name`, `.create` | release namespace with `-agents`, `true` | Where the runner and its pods live |
| `agents.existingSecret` | empty, generated | Secret with the key `runner-secret`, in both namespaces |
| `agents.runner.*`, `agents.gateway.image.*`, `agents.gitImage.*`, `agents.toolsImage.*` | see `values.yaml` | Images, and where the runner is placed |
| `agents.network.allowUnrestrictedNetwork` | `false` | Start even where network limits don't work. Repository code can then reach your network |
| `agents.network.toolsHosts`, `.privateHosts`, `.extraGatewayEgress` | `[]` | What commands may reach, such as a package mirror |
| `agents.network.kubernetesApiPorts` | `[443, 6443]` | Ports on which the runner reaches the cluster's API |
| `agents.storage.className`, `.work`, `.clean`, `.account` | cluster default, `10Gi`, `5Gi`, `1Gi` | Volumes of a run and of a sign-in |
| `agents.limits.*`, `agents.resources.*` | 60 and 10 minutes, 4 GB and 2 CPUs | Limits of a run |
| `agents.pods.allowSharedProcessLimit` | `false` | Start even where nothing limits the processes of a single pod. Runs then share one limit |
| `agents.pods.*` | see `values.yaml` | Pull policy, `runtimeClassName`, node selector and tolerations of the pods |

See `values.yaml` for the full list, including node selectors, tolerations and affinity for each component.

## Things to know

- **Upgrades and migrations.** The API applies database migrations as it starts, taking a database lock so that several API pods starting together take turns. Upgrading is therefore just rolling out the new image. To run migrations as a separate step instead, run `node src/db/migrate.ts` in the API image before the rollout.
- **Changing the bundled database password** after the first install does not change it inside PostgreSQL, which only reads it when the data directory is created. Change it in the database first, then in the values.
- **Demo data.** `kubectl -n sprout exec deploy/sprout-api -- node src/seed.ts` adds the demo workspace.
- **Pods run without root**, with a read-only filesystem and no service account token. Only the runner for agents has one.

## Checking changes to the chart

```sh
helm lint charts/sprout
helm template sprout charts/sprout | kubeconform -strict -summary -
helm template sprout charts/sprout --set agents.enabled=true --set agents.claudeImage=x | kubeconform -strict -summary -
```
