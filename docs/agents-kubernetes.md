# Installing agents on Kubernetes

How to add agents to a Sprout that is installed with the [Helm chart](../charts/sprout/README.md). They are **off by default**. With them, people can sign in to Claude Code, or to [Codex](#adding-codex) if you add it, and have it work on issues. It opens draft pull requests in public repositories on github.com. In any other its changes stay in the run and are deleted with it. That part has [not been tried with the real GitHub](agents-publishing.md#the-provider-trial). What agents protect against, and how, is in the [design](agents-design.md).

## What you need

**In the cluster**

| | |
| --- | --- |
| NetworkPolicy that is enforced | By Calico, Cilium or kube-router, for example. Many clusters accept these policies and ignore them |
| A limit on the processes of each pod | `podPidsLimit` of 4096 or less in the kubelet configuration of every node that runs agents. Many clusters have none |
| Storage | A default StorageClass that makes `ReadWriteOnce` volumes, or name one in `agents.storage.className`. A run asks for 25 GiB in four volumes, and each person's sign-in for 1 GiB |
| Room on one node | About 4.5 GB of memory for each run, all on the same node. Two runs go at once, unless you set `SPROUT_AGENTS_AT_ONCE` in `api.extraEnv` |
| `linux/amd64` nodes | The published images are for nothing else. In a mixed cluster set `agents.pods.nodeSelector` and `agents.runner.nodeSelector` to `kubernetes.io/arch: amd64` |
| A way out | Straight to the internet: on port 443 for Anthropic, OpenAI if you add Codex, and your code host, and on any port for the commands of agents. A cluster that only gets out through a proxy will not do |

The runner tests the first two before anything starts. If one is missing, nothing starts and its log says why. It tries the limit on processes on one node only, so make sure that the others have it too.

**In Sprout**

- An [encryption key](../charts/sprout/README.md#encryption-key) and an HTTPS address, because agents only work on repositories connected through an installed [GitHub App](integrations.md).
- For pull requests, [what publishing needs at GitHub](agents-publishing.md#what-it-needs-at-github). An app that Sprout created has the permissions already, unless an older version made it.

**For yourself**

- The right to create namespaces, and Roles in them. The chart makes no ClusterRole.
- A registry that your cluster can pull from, for one image. Sprout does not publish an image with Claude Code. If you run Sprout for other people, read [what Anthropic's terms say about that](agents-design.md#2-what-anthropics-terms-allow) first.

## Installing

This takes the release to be called `sprout`, in the namespace `sprout`. Agents then get the namespace `sprout-agents`.

**1. Get one version of Sprout.** The chart, the published images and the image you build must be from the same one.

```sh
git clone https://github.com/zephrynis/sprout.git && cd sprout
TAG=sha-$(git rev-parse --short=7 HEAD)
```

Images are only published for commits that change more than docs and the chart. If `docker manifest inspect ghcr.io/zephrynis/sprout-runner:$TAG` finds nothing, check out an earlier commit.

**2. Build the image with Claude Code**, and push it to your registry:

```sh
CLAUDE_IMAGE=registry.example.com/sprout-claude:$TAG
docker build --platform linux/amd64 --target claude -t $CLAUDE_IMAGE apps/runner
docker push $CLAUDE_IMAGE
```

For Codex as well, see [below](#adding-codex).

**3. Only if a registry needs a password:** make the namespace for agents yourself, because pods can only use pull secrets of their own namespace.

```sh
kubectl create namespace sprout   # unless Sprout is installed already
kubectl create namespace sprout-agents
kubectl label namespace sprout-agents pod-security.kubernetes.io/enforce=restricted
for namespace in sprout sprout-agents; do
  kubectl -n $namespace create secret docker-registry regcred \
    --docker-server=registry.example.com --docker-username=<name> --docker-password=<password>
done
```

**4. Add this to your values**, with your image and tag:

```yaml
imageTag: sha-1234567
# imagePullSecrets: [{ name: regcred }]   # only with step 3
agents:
  enabled: true
  claudeImage: registry.example.com/sprout-claude:sha-1234567
  # namespace: { create: false }          # only with step 3
```

**Commands of agents can use the internet**, so that they can install packages and read documentation. That also means that **any code an agent can read can be sent anywhere**, private repositories included: by the code itself, by a package it installs, or by an agent that follows instructions hidden in an issue or on a web page. Your private networks, the cluster, cloud metadata and other runs stay out of reach. See [what commands can reach](#what-commands-can-reach) to change this.

**5. Install or upgrade:**

```sh
helm upgrade --install sprout charts/sprout --namespace sprout --create-namespace -f values.yaml
```

**6. Check it.** The first command waits until every node has the images. The second takes a minute or two to say `Agents can start here.`, or what is wrong.

```sh
kubectl -n sprout-agents rollout status daemonset/sprout-runner-images
kubectl -n sprout-agents logs deployment/sprout-runner
```

**7. Turn agents on.** The owner of a workspace does that under **Settings → Agents**. Each person then signs in to Claude Code under **Account settings → Agents**, and **Start work** appears on issues.

## Adding Codex

Optional, and beside Claude Code, which stays required. Build its image from the same version of Sprout and push it:

```sh
CODEX_IMAGE=registry.example.com/sprout-codex:$TAG
docker build --platform linux/amd64 --target codex -t $CODEX_IMAGE apps/runner
docker push $CODEX_IMAGE
```

```yaml
agents:
  codexImage: registry.example.com/sprout-codex:sha-1234567
```

After the upgrade **Codex** is under **Account settings → Agents**. People sign in there with their own ChatGPT plan or a key of the OpenAI API, and choose the agent and its model when they start work, send an agent back or ask for a review. For a ChatGPT plan, signing in with device codes has to be allowed in ChatGPT's security settings. If you run Sprout for other people, check OpenAI's terms for that yourself.

Containers with Codex reach `chatgpt.com`, `auth.openai.com` and `api.openai.com`, and nothing else. If you take the image away again, disconnect the accounts first: without it the sign-ins stay in their volumes.

## What commands can reach

By default every public IPv4 address, on any port, and nothing else. It goes through a gateway that each run has to itself, which refuses names that lead to a private address. The container with Claude Code reaches only Anthropic, that with Codex only OpenAI, and those that fetch and push only the code host.

**Machines of yours with a public address** can be reached like any other. If some of them trust your cluster by its address, or the public addresses of your nodes offer something that others are kept from, keep commands away from them. The node a run is on is always refused:

```yaml
agents:
  network:
    blockedAddresses: ["198.51.100.0/24"]   # yours
```

**To allow only some hosts**, turn the internet off and list them. Without `toolsHosts` that is the npm registry. Whatever is listed can still receive data, so a read-only package mirror of your own is the safest:

```yaml
agents:
  network:
    openInternet: false
    toolsHosts: ["mirror.example.com:443"]
    # Only if it has a private address. Both are needed then.
    privateHosts: ["mirror.example.com:443"]
    extraGatewayEgress:
      - to: [{ ipBlock: { cidr: 10.1.2.3/32 } }]
        ports: [{ protocol: TCP, port: 443 }]
```

A private host can be listed in the same way while the internet is open.

Programs find the gateway through the usual variables, such as `HTTPS_PROXY`. npm, pnpm, corepack, Node's `fetch`, curl, pip and git over https work. Git over SSH, and anything over UDP or IPv6, does not.

## If it does not work

| What you see | What to do |
| --- | --- |
| `Nothing keeps a single pod from starting 4096 processes` | Set `podPidsLimit` on the nodes. Or accept it with `agents.pods.allowSharedProcessLimit: true`: one run can then keep others on its node from working |
| `The network limits of a pod did not take effect`, or a test container that can reach something | Install a network plugin that enforces NetworkPolicy. `agents.network.allowUnrestrictedNetwork: true` starts agents anyway, but code from a repository can then reach your network |
| A command gets `403` or `CONNECT tunnel failed` | The gateway refused the host: it leads to a private or blocked address, or `openInternet` is off and it is not listed. `502` means that the host could not be found or reached. While the run works, `kubectl -n sprout-agents logs -l sprout.kind=gateway --tail=-1` shows each attempt |
| `ImagePullBackOff` in the agents' namespace | `kubectl -n sprout-agents describe pod <name>` says which image. Check its address, and the pull secret in **that** namespace |
| `A pod did not start in time` | No node has room, or no volume could be made. `kubectl -n sprout-agents get events` says which |
| *Agents are not working on this installation right now* in Sprout | The runner's log says why |
| It worked, and there is no pull request | The page of the run says why, and so does `kubectl -n sprout logs deployment/sprout-api` after `could not publish`. See [When something is refused](agents-publishing.md#when-something-is-refused) |
| No **Agents** page in the account settings | The API runs without agents. Check that the upgrade had `agents.enabled: true` |

The runner tests the cluster again by itself, so there is no need to restart it after a change.

## Later

- **Upgrading:** repeat steps 1, 2 and 4 to 6. **Build the Claude image again each time**, and that with Codex, also if the version of the program is the same: they contain a part of Sprout that has to fit the runner. Give them a new tag, or nodes keep the old ones.
- **Upgrading from before commands could use the internet:** they can afterwards, also if you had set `agents.network.toolsHosts`. To keep to that list, set `agents.network.openInternet: false` before you upgrade.
- **Without Helm's memory**, such as with Argo CD or `helm template`, the secret between the API and the runner would change each time. Make it yourself, at least 32 characters and the same in both namespaces, and name it in `agents.existingSecret`. Its key is `runner-secret`.
- **Turning agents off, storage, and removing everything** are in the [chart's README](../charts/sprout/README.md#agents).
