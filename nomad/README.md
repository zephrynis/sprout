# Sprout on Nomad

[`sprout.nomad.hcl`](sprout.nomad.hcl) deploys Sprout to a [Nomad](https://developer.hashicorp.com/nomad) cluster: the web frontend, the API and a single-instance PostgreSQL. They run side by side on one node, and only the web frontend can be reached from outside.

You need Nomad 1.10 or newer, and a node with Docker and the [CNI plugins](https://developer.hashicorp.com/nomad/docs/networking/cni) in `/opt/cni/bin`, which Nomad's `bridge` networking uses.

[Agents](../docs/agents-kubernetes.md) are not available on Nomad.

## 1. Volumes

The database and the files attached to comments are kept in two volumes. **Both have to be on the same node**, and Sprout then always runs there. Pick one from `nomad node status -verbose`, which shows full IDs, and create them:

```sh
NODE=<node ID>

# The numbers are the users that PostgreSQL and the API run as.
for volume in sprout-db:70 sprout-attachments:1000; do
  nomad volume create - <<HCL
type      = "host"
name      = "${volume%:*}"
node_id   = "$NODE"
plugin_id = "mkdir"

parameters {
  uid  = "${volume#*:}"
  gid  = "${volume#*:}"
  mode = "0700"
}

capability {
  access_mode     = "single-node-single-writer"
  attachment_mode = "file-system"
}
HCL
done
```

Stopping the job keeps them. Back both up together. There are no backups or replication.

## 2. Secrets

The job reads its secrets from the [Nomad variable](https://developer.hashicorp.com/nomad/docs/concepts/variables) `nomad/jobs/sprout`, which no other job can read by default:

```sh
nomad var put nomad/jobs/sprout \
  POSTGRES_PASSWORD="$(openssl rand -hex 24)" \
  SPROUT_SECRET_KEY="$(openssl rand -base64 32)"
```

`SPROUT_SECRET_KEY` is optional. The deployment guide explains [what it protects and why to back it up](../docs/deployment.md#encryption-key).

Everything else in the variable that starts with `SPROUT_` is passed to the API too. So to keep attachments [in a bucket](../docs/deployment.md#attachments), add `SPROUT_S3_URL` and the settings beside it. The volume for attachments is still needed, but stays empty.

`nomad var put` replaces the whole variable. To change one item and keep the others:

```sh
nomad var get -out json nomad/jobs/sprout | jq '.Items.SPROUT_S3_REGION = "eu-central-1"' | nomad var put -in json -
```

The API and the web frontend restart by themselves when it changes. Changing `POSTGRES_PASSWORD` after the first start does not change it inside PostgreSQL, which only reads it when it creates the database. Change it there first.

## 3. Run

```sh
nomad job run -var image_tag=sha-<commit> -var public_url=https://sprout.example.com nomad/sprout.nomad.hcl
```

**There is no release yet**, so take a `sha-<commit>` tag, with the first 7 characters of a commit on `main`. See [Container images](../docs/deployment.md#container-images). To upgrade, run it again with another tag: Nomad stops the old version, then starts the new one.

| Variable | Default | |
| --- | --- | --- |
| `image_tag` | none, required | Tag of both of Sprout's images |
| `public_url` | empty | The address people open Sprout at |
| `port` | `8080` | Port of the node that Sprout is served on |
| `datacenters` | `["*"]` | Where the job may run |
| `web_image`, `api_image` | `ghcr.io/zephrynis/sprout-web`, `ghcr.io/zephrynis/sprout-api` | To use your own builds |

## Exposing it

Sprout's session cookie is marked Secure, so **sign-in only works over HTTPS** (localhost is the one exception). The job serves plain HTTP on the node's port 8080, so put a proxy that terminates TLS in front of it, and keep others from reaching that port. The proxy has to set `X-Forwarded-For` and let requests of 25 MB through, the largest an attachment can be.

The job registers the service `sprout` with Nomad's own service discovery, for proxies such as Traefik that can read it.

## Good to know

- **Demo data.** `nomad alloc exec -task api -job sprout node src/seed.ts` adds the demo workspace.
- **After restoring a backup of the database**, run `nomad alloc exec -task api -job sprout node src/db/restored.ts` once, so that browsers read their copy anew.
