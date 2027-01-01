# AI development in Sprout: design

**Status: being built in the steps of section 12. So far there are the tables and settings of step 2, the runner interface of step 3, the Docker containers and gateway of step 4, signing in to Claude Code of step 5, fetching and working of step 6, publishing of step 7, the screens of step 8, the Kubernetes backend and Helm values of step 10, several repositories in a run of step 11, and follow-up runs of step 13. An agent can also [work with its issue](#working-with-the-issue). An agent can work on an issue in the repositories it needs and open draft pull requests, in public repositories on github.com. That has [not been tried with the real GitHub](agents-publishing.md#the-provider-trial). It can be [installed on Kubernetes](agents-kubernetes.md); with Compose that is step 9.** Written 23 December 2026 against `main` at `16cc3a2`, for SPR-57. Revised the same day after the owner's decisions on pushing, repositories and workflows, and again after a security review.

First release: someone presses **Start work** on an issue. An agent works on it in isolated containers, with the browser closed if they like. It pushes to its own branches as often as it wants, in one or more repositories, and opens linked draft pull requests. They are reviewed and merged in Sprout by people, and [another agent can review them too](agents-reviews.md). Claude Code came first, and [Codex](#codex) can be added; GitHub's native stacks, triage and summaries come later.

## 1. The design in short

- **Three things never share a container:** the Claude sign-in, the repository's code while it runs, and the token that can push.
- **A separate, optional runner service** controls containers. The main app never gets Docker or cluster access.
- **Each person signs in to their own Claude account** inside the unmodified Claude Code program. Sprout never reads, copies or stores the credential in its database.
- **Off by default.** Without the extra install step there is no runner, no container permission and no button.
- **An agent pushes freely, but only to its own branches.** A trusted part of Sprout enforces this. The agent never holds a token that can write.
- **Sprout never merges, approves or marks ready for an agent.** That is guaranteed: the code path does not exist. **Whether the agent's code can get itself merged is not Sprout's to guarantee**, because the repository's own CI runs that code, sometimes with write access. Only rules on the code host can stop that (section 5).

```
 Browser ── web ── API ── Postgres
                    │  private network, shared secret
                    ▼
                  Runner ── Docker socket, or a Kubernetes Role in one namespace
                    │ creates
   ┌────────────────┼──────────────────────────────────────────────┐
   │ FETCH     WORK                         PUBLISH, on each push   │
   │ read      ┌─────────┐  MCP  ┌───────┐  ┌──────────┐  ┌───────┐ │
   │ token     │ Claude  │──────►│ Tools │  │ Check    │─►│ Push  │ │
   │           │ sign-in │       │ repo  │  │ no token │  │ write │ │
   │           │ no shell│       │ code  │  │          │  │ token │ │
   │           └────┬────┘       └───┬───┘  └────▲─────┘  └───┬───┘ │
   └────────────────┼────────────────┼───────────┼────────────┼─────┘
                    ▼                ▼ commits   │            ▼
              Gateway: the only way out. Commands get to the public
              internet, every other container only to its own hosts.
              Also a drop box for commits waiting to be published.
```

## 2. What Anthropic's terms allow

Quoted from [Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance), read on 23 December 2026. This is my reading, not legal advice.

| Condition | What it means here |
| --- | --- |
| "preinstalling or running Claude Code in your products or services (e.g. in hosted sandboxes or other agent infrastructure) requires agreeing to our Commercial Terms of Service" | This applies to whoever hosts it for others, **even if they built the image themselves**. Building it only means Sprout does not distribute it. |
| "The Claude Code binary must not be modified" and customers "may not remove, disable, or restrict any authentication method built into it" | Install it as published. Never set `forceLoginMethod`. The network list must be extendable, so that Bedrock and similar can be reached. |
| "Each end user must authenticate with their own Anthropic API key, Claude subscription plan credentials, or 3P inference provider credential" | A run always uses the account of the person who started it. No shared or fallback account. |
| "developers may not collect, store, or intermediate Claude.ai credentials or session tokens — sign-in to a Claude account must complete through Anthropic's own flow" | No "Sign in with Claude" button of our own, no pasted `claude setup-token` value, no copy in Postgres, and no proxy that adds the subscription token. |
| Nor does it "prevent an end user from signing in to the unmodified Claude Code binary with their own Claude subscription, including where a platform hosts Claude Code" | This allows hosting the unmodified program, on the conditions above. It does not clearly allow Sprout to relay a sign-in or keep the resulting file. |
| Products using the Agent SDK "should use API key authentication" | Run the `claude` program itself, not the SDK. |
| You can't use the names or logos "as part of your own product, feature, or company name" | The feature is called **Agents**. "Runs Claude Code" in plain text is fine. |

**Owner's decision: subscription sign-in ships without waiting for Anthropic.** Sprout is open source and self-hosted, with no hosted version planned. Running Claude Code through it on your own server is treated like running it there directly. This relies on the following, which the build must keep:

- Claude Code is unmodified and does the sign-in with Anthropic itself.
- Sprout passes the one-time code straight to it, without saving or logging it.
- Only Claude Code reads or writes the credential file, in a volume for that person alone.

The terms do not address the code passing through Sprout's page, so this remains an interpretation. Someone who runs an instance for other people holds their sign-in files on that server, and should read the conditions above.

Headless use on a plan is currently normal use: Anthropic's [help article](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan) says `claude -p` still draws from subscription limits. A change to that was announced and then paused in 2026, so it may return. "Advertised usage limits … assume ordinary, individual usage".

## 3. Architecture

| Part | Does | Holds | Must never have |
| --- | --- | --- | --- |
| **API** (existing) | Permissions, queue, history, deciding what may be pushed, opening pull requests | Database, encryption key, code host tokens | Docker or cluster access |
| **Runner** (new, one instance) | Starts, stops and watches containers from fixed templates | Docker socket, or a namespaced Role | Database, encryption key, a public port |
| **Gateway** (new, one small container for each private network) | Forwards allowed traffic for run containers. Holds publish requests until the runner collects them | What each container may reach, a password per run container, files waiting to be checked | Any credential for those hosts |

**The API calls the runner**, never the other way round, so the runner knows nothing about Sprout's data and any API instance can reach it. Run state lives in Postgres and on container labels, so either side can restart.

**The runner does not take orders for arbitrary containers.** A request names a stage and a run, plus a few checked values. Images, mounts, users, limits and networks come from the runner's own configuration. This matters because access to the Docker socket is, in effect, root on the host.

```ts
interface Runner {
  check(): Promise<{ ready: boolean; problems: string[] }>        // includes a real network test
  prepare(): Promise<void>                                        // begins that test early if it is due
  startSignIn(account: AccountId, method: 'subscription' | 'console'): Promise<SignInId>
  signIn(id: SignInId): Promise<SignInStatus>                     // output so far, and how it ended
  enterCode(id: SignInId, code: string): Promise<void>
  cancelSignIn(id: SignInId): Promise<void>
  account(account: AccountId): Promise<AccountDetails | null>     // who the program says is signed in
  removeAccount(account: AccountId): Promise<{ output: string }>  // what the program said about signing out
  startStage(run: RunId, stage: 'fetch' | 'work', input: StageInput): Promise<void>
  requests(run: RunId): Promise<AgentRequest[]>                   // open, sync, publish or about the issue; never trusted
  publish(run: RunId, request: RequestId, allowed: AllowedPush): Promise<PublishResult>
  published(run: RunId, request: RequestId): Promise<PublishResult | null>  // how that ended; begins nothing
  answer(run: RunId, request: RequestId, answer: Answer): Promise<void>
  status(run: RunId): Promise<RunStatus>                          // of both stages
  events(run: RunId, after: Cursor, options?: { follow?: boolean }): AsyncIterable<RunnerEvent>
  stop(run: RunId): Promise<void>
  remove(run: RunId): Promise<void>
  list(): Promise<RunId[]>                                        // for tidying up after a restart
}
```

The exact types and promises are in `apps/runner/src/runner.ts`, and what a call may contain is in `input.ts` beside it. Fetching can happen again while work goes on, which is how *open* and *sync* are met. Each publish request is pushed at most once: asking again returns the first result, so an API that restarted can still learn it.

| | Docker | Kubernetes |
| --- | --- | --- |
| Fetch, check and push | Containers, one after the other | One pod each, never restarted automatically |
| Work stage | Two containers on a private network for that run | **Two pods**, kept on one node so they can share the working files |
| Working files | Named volume per run | Volume claim per run, default storage class |
| Claude sign-in | Named volume per person | Volume claim per person |
| Fetch and push tokens | Sent over standard input | Short-lived Secret, mounted only by that container |
| Limit on processes | Per container, by Docker | Per pod, by the node's `podPidsLimit`, which the operator has to set. Without it nothing starts, unless the operator accepts one limit for all runs on a node |
| Network limits | `internal` network in `isolated` mode, which has no address on the host either; only the gateway is also outside. Needs Docker Engine 28 | NetworkPolicies: one shuts every pod in, one lets the gateways out, and one for each private network lets its own pods reach each other. All direct exits are blocked, including DNS, the cluster API and cloud metadata addresses |

Containers in one Kubernetes pod share a network address, so a NetworkPolicy cannot tell them apart. That is why nothing with different network limits shares a pod. The gateway also asks for a password that differs per container, and the MCP server accepts only its own run's Claude container. It is given a hash of that token and not the token, because repository code beside it can read all it has.

### The work stage

The agent program and the code it works on are separate:

- **Claude container:** Claude Code, the sign-in volume and the working files. It has no shell tool, no git and no repository toolchain. It can only reach Anthropic.
- **Tools container:** the repository's toolchain, git and the working files. It has one small MCP server: run a command, *open* a repository, *publish* and *sync* (section 6), and three tools for [the run's issue](#working-with-the-issue). It has no code host or Claude credentials, and can only reach package registries and the drop box.

Claude edits files directly and runs commands, including git, through the MCP server. The proposed command uses documented options:

```
claude --restricted -p … --tools Read,Edit,Write,Glob,Grep
       --strict-mcp-config --mcp-config <ours> --permission-mode dontAsk
       --allowedTools Read,Edit,Write,mcp__sprout_tools__run,…open,…publish,…sync
       --no-session-persistence --max-turns … --output-format stream-json --verbose
```

`--restricted` removes tools that run commands, keeps file tools inside the working directory and some of Claude Code's own files, and ignores the repository's own Claude settings. That last point matters: without it, `claude -p` "runs the hooks in a project's `.claude/settings.json`", which would be repository code beside the sign-in. Because some of Claude Code's own files stay reachable, the flag is not trusted alone: the tests below run again for every version. `bypassPermissions` is never used. The repository's `CLAUDE.md` or `AGENTS.md` is passed in as text instead.

### What I tested

Claude Code 2.1.357 on Docker Desktop, with a fake Anthropic API, dummy credentials, no Linux capabilities and a read-only system. Everything was removed afterwards.

| Question | Result |
| --- | --- |
| Can file tools read or write the sign-in folder, directly or through a symlink planted in the repository? | Refused |
| Does a repository's start-up hook run? | Not with `--restricted`. It did in the comparison without it |
| Can Claude run a command in the tools container, which has a different user and no sign-in? | Yes |
| Does `claude auth login` work without a terminal? | It prints the address and reads the code from standard input. Only a wrong code was tried |
| Is a sign-in file in a volume picked up by new containers? | A dummy file was, by two in a row. A real sign-in was not tried |
| Can an `internal` Docker network reach the internet, or a port published on the host? | Neither, on Docker Desktop. An ordinary network reached both |
| Could Claude Code's own command sandbox replace the second container? | Not with these settings: it could not start |

## 4. Signing in to Claude

**Account settings → Agents → Connect Claude Code.** Shown only where a runner is set up.

1. The runner starts a sign-in container with only that person's volume, and runs `claude auth login` (or `--console`, for API billing).
2. The page shows the program's own output and its link. The person signs in on Anthropic's site.
3. Anthropic shows a code. The person pastes it into an input labelled as going to Claude Code. Sprout passes it on without saving or logging it. If it is not complete, the program says so and takes another.
4. Claude Code writes its own credential file. The container ends.
5. The runner runs `claude auth status` and passes on only: connected or not, the kind of account, and when the sign-in ends. The program also names the email address and organisation, which are dropped there. It does this however the attempt ended, because a sign-in can be saved just before a cancel or a timeout. If the program cannot be asked, the page says so instead of reporting a failure. After every attempt that did not succeed, the page offers to delete what is there.

The page needs a browser session, allows one attempt at a time, and gives up after 10 minutes, or once the program has printed 1 MB. It is plain text and an input, so it works on a phone. The attempt carries on if the page is closed. Whatever the page changes, it sends the revision of the account it showed, so a tab that is out of date cannot replace, cancel or delete a sign-in that was made in another one. The revision also names the account's owner, so neither can a tab that was left open before someone else signed in to Sprout. A sign-in is never replaced or removed under a run that is about to start: Sprout saves that a start may be on its way in the same step in which it checks the revision, and before it changes the sign-in it has the runner stop such a run for good. If the runner can't be told, the sign-in stays as it is.

**Storage**

- One volume per person, named with a random ID. It is mounted only for that person's sign-in and Claude containers.
- The file is **not encrypted by Sprout**. On Linux, Claude Code keeps it as `.credentials.json` with mode `0600`. Anyone with root on the server, or access to volume backups, can read it. Say so on the page and in the docs, and leave these volumes out of backups.
- Before each run, everything in the volume except the sign-in and account files is deleted, so one run cannot leave settings behind for the next.
- **Disconnect** runs `claude auth logout`, then deletes the volume, also if signing out failed. The page shows what the program said, because it may not have reached Anthropic, and the sign-in then has to be revoked there. Deleting an account must do the same; Sprout cannot delete accounts yet.
- Sign-ins end on a date, and "using Claude Code doesn't extend the login". Sprout warns ahead of it and refuses to start a run that would outlast it.
- One run at a time per person, because two containers renewing the same sign-in is untested.

## 5. Threats

Treat the issue, its comments, the repository, its dependencies and all command output as hostile. Assume the agent **can** be talked into anything its tools allow. The limits are in what it can reach, not in the prompt.

| Threat | Defence | What remains |
| --- | --- | --- |
| **Instructions hidden in an issue or repository** | The starter sees exactly what will be sent, and who wrote it. If the issue changes first, Sprout asks again. No access to Sprout, except for [three requests about its own issue](#working-with-the-issue). Comments it reads later are quoted, and nobody has looked at them first. A person merges | Bad or subtly harmful code in the pull request. Review is the real defence. **Commands can read web pages, which can hold instructions too, and can send out what the agent can read** |
| **Repository code steals the Claude sign-in** | It runs in another container, as another user, without that volume | A bug in Claude Code, the container system or the kernel |
| **The agent pushes elsewhere, or asks Sprout to merge** | It has no write token. The push container has one for seconds, runs nothing from the repository, and pushes only the exact branches the API allowed (section 6). Sprout has no merge operation for runs | A bug in those checks |
| **The code host's automation runs the agent's code, and that merges, pushes or leaks** | **Not something Sprout can prevent.** Sprout refuses workflow edits by default, but existing workflows run scripts the agent *can* edit. The rules below are the real limit | **Every push can start CI, with whatever secrets and write access it has, before anyone has reviewed it.** The owner accepts this |
| **New code slips in after review** | Publishing stops once a pull request leaves draft or enters merge automation | A moment between that check and the push. Rules on the code host are the backstop |
| **Tampered git data attacks the publish step** | Only commits cross over, never the agent's `.git` folder, its settings or hooks. They are checked with no token and no internet, and pushed from a fresh repository | A bug in git |
| **Code is sent elsewhere** | **Nothing prevents it by default** (decision 6). An operator can hold commands to listed hosts. The containers with the Claude sign-in or a token for the code host reach only the hosts they need | **Whatever the agent can read can be sent anywhere**: code, also of private repositories, its history, and the issue. Repository code and its dependencies can do that, and so can an agent that follows hidden instructions. The gateway logs host names, not contents. Even with a list, a package registry can receive data |
| **Commands reach the operator's network** | They get out only through the gateway. It looks up each name itself, refuses every address that is not public, and connects to the very address it checked, so neither a changed DNS entry nor a redirect gets around that. In Kubernetes a NetworkPolicy keeps the gateways to public addresses as well | Machines of the operator that have a public address and trust the cluster by it, unless they are listed in `blockedAddresses`. The node of the run is always refused |
| **Code moves between repositories** | A run can reach only what both the workspace tracks and the starter can access. Owners can exclude a repository. Private-to-public publishing is refused by default (section 6) | Hidden instructions could make a run open **any** of those repositories, and copy between private ones. The rule is a publication policy, not data-loss prevention |
| **One user reaches another's run or sign-in** | Every query is limited to the workspace and re-checks membership. Logs also need access to the repositories involved (section 7). Separate networks, volumes and passwords per run | A break-in to the runner reaches every sign-in |
| **The main app is broken into** | It can only ask the runner for fixed stages | It could start runs on people's accounts, and it already holds code host tokens |
| **Escape from a container** | Non-root, no capabilities, no privilege gain, read-only system, default seccomp, limits on memory, CPU and processes, no service account token | Containers share the host's kernel. Use gVisor or a separate machine where users don't trust each other |

### Protecting the main branch

Leaving out the push trigger, or keeping pull requests in draft, does not stop CI. GitHub runs `pull_request` workflows when a pull request is [opened or updated](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#pull_request), drafts included. Because the agent's branches are in the same repository, those workflows don't get the limits that apply to forks. So "agents can't merge" is only as strong as the rules on the destination branch.

**Strongly recommended for every branch that agents' pull requests target:**

- Require a pull request, passing checks and an approval from someone other than the last person to push. Dismiss stale approvals.
- Apply the rules to administrators too, and let no app, bot or workflow bypass them. GitHub exempts administrators by default.
- Don't let GitHub Actions create or approve pull requests, and check for bots that approve or merge by themselves.

**Also check what CI can do:**

- Any workflow that runs on pushes, pull requests, `pull_request_target` or `workflow_run` and has secrets or write access. Include the reusable workflows and actions it calls.
- Self-hosted runners: the agent's code runs on that machine, inside that network. Use throwaway ones, or none, for agents' branches.
- Make the default workflow token read-only. Keep valuable secrets, including deploy and package-publishing ones, in environments that need a reviewer and accept only protected branches.

Sprout shows this list in the workspace's agent settings, and warns about each repository whose rules are missing or can't be read (decision 12). It cannot confirm that CI is safe.

**Two limits to know about.** GitHub offers [branch protection](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches) on private repositories only with a paid plan; on Free, nothing on GitHub's side stops a privileged workflow from merging. And someone working alone can't approve their own pull request, so requiring an approval would block them. They can require a pull request and checks, but must then rely on their workflows having no write access.

In Sprout's own repository, the image build job is granted `packages: write` on pull requests too. It should lose that before agents are used there.

**Not suitable for strangers.** The defaults are meant for a team whose members trust each other, working on repositories they chose. I would not offer this on a public instance with open sign-up.

## 6. Git access

Sprout's rule today is that the workspace's connection only reads, and every change is made with the account of the person who pressed the button. This design keeps that rule.

### Tokens

| | Fetch (read) | Push (write) | When |
| --- | --- | --- | --- |
| **GitHub** | The app's installation token, limited to one repository and reading contents. Lasts an hour | The person's own sign-in, narrowed by GitHub's [scoped token endpoint](https://docs.github.com/en/rest/apps/apps#create-a-scoped-access-token) to one repository and *Contents: write*. Made for each push. Sprout asks GitHub to cancel it afterwards, which can fail | First release |
| **Forgejo** | The workspace's token | A token the person makes, limited to one repository. Forgejo's own sign-in gives full account access, so it is refused here | Later |
| **GitLab** | The workspace's token | Needs the `write_repository` scope, which Sprout does not request. It covers every project the person can reach, and cannot be narrowed to one | Later; its actions are off by default today anyway |

- A pasted GitHub token cannot be narrowed, so the first release needs people to sign in through the GitHub App.
- **The token is not the safeguard.** GitHub cannot limit one to a branch, and [its permission list](https://docs.github.com/en/rest/authentication/permissions-required-for-github-apps) puts merging a pull request under *Contents: write*, with nothing further needed. The same permission updates any branch that is not protected. So the limit has to be in who holds the token and what they do with it.
- **No narrowed token, no push.** If narrowing fails, or GitHub reports other permissions than asked for, the push is refused. Sprout never falls back to the person's full token. How many repositories the token reaches is not a reason to refuse (the owner's decision of 24 December 2026): [what that leaves open](agents-publishing.md#the-token-may-reach-more-than-one-repository).

### Which branches belong to a run

The owner asked for one branch that the agent alone may push to. A stack needs several, so this design reads it as **one private set of branches per run**: everything under `<prefix>/<issue key>-<run ID>/` in each repository of the run, such as `sprout/spr-57-k3f9/1-schema`. A run without a stack simply has one. Sprout builds this part, and the agent only names the last part. The issue key in the name makes the existing linking work.

**The name limits where a run may push, but does not prove a branch is its own.** Anyone who can write to the repository can use the same name. A branch belongs to a run only if the run created it when nothing was there, and its tip is still the exact commit Sprout last pushed.

**The prefix is a workspace setting**, `sprout` by default. Workspace owners can change it, and may include `{user}` for the GitHub username of the person who started the run, such as `{user}/agents`. It is one setting, not one per person, so a team's branch names and CI filters stay predictable. Sprout rejects values that are not valid in a branch name. The issue key and run ID are always added, and a run keeps the prefix it started with.

### How a push happens

1. The agent commits with ordinary git in the tools container, then calls **publish** with a repository, its branches from bottom to top, and pull request titles and descriptions.
2. The commits go to the drop box as a git bundle. That request is untrusted: repository code could have sent it too.
3. The **API** checks the run is still going, the person is still a member with a working connection, they can still write to the repository, and it has not been excluded. It reads the current branches and pull requests from GitHub, and writes the exact list of allowed branches with the commit each must be at now, or that it must not exist yet.
4. **Check** (no token, no internet) starts from a clean copy of the repository's history that *fetch* made and the tools container could never write to. It imports the agent's commits with git's integrity checks on, and applies the rules below to **every new commit and each of its parents**, not just the final difference. It hands over a pack of objects and the list of commits, and nothing else: no repository, settings or hooks.
5. **Push** (token, reaches only the code host) builds a fresh repository with its own fixed settings from the clean copy and that pack, and confirms the commit IDs. It then sends each exact commit to its full branch name, all or nothing: `--atomic`, with `--force-with-lease=<branch>:<expected commit>` for each. An empty expected commit means the branch [must not already exist](https://git-scm.com/docs/git-push).
6. The **API** opens or updates the pull requests, reads them once more, and tells the agent how it went. If one left draft in the meantime, the starter is told that a late push may have got in. Otherwise the agent can carry on and publish again.

There is no approval, and only a generous limit on [how often and how much](agents-publishing.md#limits). Requests of one run are handled one at a time. A refusal goes back to the agent as a message, and appears in the log.

**A push is refused if it would:**

- touch anything outside the run's prefix, or any tag, or delete a branch;
- create a branch that already exists, or change one whose tip is not the commit Sprout recorded, until the agent has synced;
- rewrite a branch that anyone else has changed;
- affect a pull request that is frozen (below);
- put an upper layer's commits into the branch below it, which would fold one pull request into another;
- start from older history than the run's starting commit, which could bring back an old, unsafe workflow;
- change files in `.github/workflows` in any of its commits, unless the workspace allows it (below). Each commit's folder must match one of its parents';
- break the private-to-public rule (below);
- carry commits with another committer email than the starter's. The name is free text and is not checked;
- add submodules or Git LFS, which fetching refuses too, or more than a set size (100 MB by default).

**When a pull request is frozen.** Publishing to a branch stops once a pull request that contains it is no longer a draft, has auto-merge on, is in a merge queue or has a merge under way. Sprout looks at **every** open pull request from that branch, and at those built on top of it, whether or not the run made them. In a stack, auto-merge on an upper layer covers the ones below. To let the agent continue, a person turns automation off and makes it a draft again. When someone [sends an agent back](#what-step-13-settled) to a pull request that is ready, starting does the second part for them. A pull request into another repository cannot be found reliably, so [forks are refused, and originals with forks allow only new branches and follow-ups](agents-publishing.md#pull-requests-in-other-repositories).

This matters because GitHub [turns auto-merge off](https://docs.github.com/en/pull-requests/how-tos/merge-and-close-pull-requests/automatically-merging-a-pull-request) only when someone *without* write access pushes. The commit check in step 5 cannot cover it: it compares the branch, not the state of the pull request. The branch rules in section 5 are the backstop.

### Private code and public repositories

Once a run has opened a private repository, it can't publish to a public one. This is the default; a workspace owner can turn it off.

- **The mark is saved before access is given**, and is never removed. Follow-up runs on the same branches inherit it. Internal repositories, and any whose visibility can't be read, count as private.
- **One lock per run** covers both opening a repository and publishing. A public push already under way finishes first; anything waiting is checked again afterwards.
- **It covers every write Sprout makes to a public repository**, not only pushes: new pull requests, edits to the titles, descriptions and base of existing ones, and links. Visibility is read again before each.
- **Sprout never adds a private repository's name or link to a public pull request**, marked or not. Links between the two appear only on the run page, to people who can access both.
- **With the setting turned off**, the mark is still kept and shown on the run, and Sprout still doesn't add those names itself.

**This is a publication policy, not data-loss prevention.** It decides what Sprout publishes, and nothing more. **Commands of a run can send a private repository's code to any public address**, because they can use the internet (decision 6). It does not cover a private repository's own CI or a person copying text either. The agent also knows the issue's text and the names of the repositories it may open before any mark is set. To close the way through commands, an operator has to turn `openInternet` off and list nothing but a read-only package mirror.

### Changing workflow files

A workspace setting, **off by default**. An agent that can write workflows can have them read the repository's Actions secrets, send them anywhere (the gateway does not apply on GitHub's runners), or give the workflow token write access and use it to merge or to push to an unprotected branch. The setting says this and shows the list in section 5.

Off does not mean CI is safe: a workflow that runs `npm test` runs whatever the agent put there.

It needs Sprout's GitHub App to ask for the `workflows` permission, which each installation has to accept. Push tokens include it only for workspaces with the setting on.

### Acting without an open browser

`actAs` refuses to act without a live browser session (or [an app that starts a run](#starting-from-a-connected-app)), and its comment says background work cannot get one. The owner has agreed to a narrow exception. Pressing Start records a permission for that run: this person, their account, this workspace's repositories as far as they can access them, and this prefix, until the run ends. Only a new `actForRun` can use it, and it offers just these operations:

- push the run's branches, through the steps above;
- open a draft pull request from a run's branch, into the starting branch or another of the run's branches;
- edit the title, description and base of the run's own pull requests while they are not frozen. Grouping them as a native stack comes later.

Merge, auto-merge, approve, review and *ready* are not part of it, so there is no code path to call. A run that [reviews](agents-reviews.md) has a permission of its own, `actForReview`, for posting one review that only comments.

### Several repositories

- **Nobody picks them per run.** A run can use every repository the workspace tracks that the starter can access, except ones an owner has excluded. Write access on GitHub lets it change one; read access lets it only read. Projects don't track repositories of their own today.
- **Repositories are fetched only when needed.** The agent gets the list and asks to **open** one. The API checks the person's access at that moment, sets the private mark if needed, then fetches it from its default branch.
- Each opened repository has its own folder, starting commit, prefix, token and pull requests. In the first release they must be on the same GitHub connection.
- The tools image is set once per workspace, and what commands may reach once per installation, because the tools container starts before any repository is opened.
- The pull requests link to the issue, and to each other where the private-to-public rule allows. **Merging them is not one step:** GitHub has no merge across repositories, so the descriptions say which goes first.

### Stacks

Stacks come in two phases, so that the first release does not depend on GitHub changing branches by itself.

**First release: linked draft pull requests.** The bottom one targets the starting branch, and each other one targets the branch below it. All are in one repository. They are not registered as a stack.

| Moment | What happens |
| --- | --- |
| **Creating** | Sprout pushes the branches together, then opens the pull requests from the bottom up |
| **Changing a lower layer** | The agent rebases the layers above in its own copy and publishes. All changed branches move together or not at all. If one is frozen, nothing moves |
| **The bottom one is merged** | The agent calls **sync**, which fetches the new state with a read token, then rebases its own layers and publishes. If the run has ended, a person does it or starts a follow-up run |
| **A branch has a commit Sprout did not push** | Publishing to it is refused until the agent syncs. It can then add commits on top, but never rewrite that branch. **Who the commit claims to be from makes no difference**, since author and committer names can be faked |
| **A person closes a pull request** | The agent does not reopen it or open another for that branch |

A workflow limited to pull requests into `main` may not run for the upper layers in this phase, so their checks can be missing until they reach the bottom.

**Later: GitHub's own stacks.** GitHub has [supported them](https://docs.github.com/en/pull-requests/get-started/about-stacked-prs) since October 2026, with an API to create and extend them. Sprout would register the same pull requests as a stack. Three things then change:

- GitHub rebases the remaining layers after a merge. Sprout treats those as commits it did not push, like any other: sync first, then only add. Where more rebasing is needed, a person uses **Rebase stack**.
- Workflows for pull requests into `main` run for *every* layer, so frequent pushes to a tall stack cost CI minutes.
- GitHub [keeps approvals](https://docs.github.com/en/pull-requests/reference/stacked-pull-requests#rebasing) after a stack rebase that leaves the diff unchanged, even where stale ones are dismissed.

**Fix first: merging a stack from Sprout.** On GitHub, merging one pull request in a stack also merges every one below it, and auto-merge covers them too. Sprout already uses [the endpoint that does this](https://docs.github.com/en/rest/pulls/pulls#merge-a-pull-request-asynchronously), but its dialog doesn't say so, and it checks only the one you are looking at. This affects any stack today, whoever made it. Both *Merge* and *Merge when ready* must list the layers included with their commits, read them all again just before sending, and stop if any has changed. GitHub's request names only the top commit, so a small gap remains. This is step 1 of the delivery.

Forgejo and GitLab would get linked pull requests; what they offer for stacks has not been checked.

### Who approves what

| Action | Approval |
| --- | --- |
| Start a run | Always a person: in a browser session, or by answering Sprout's question in [an app they allowed this](#starting-from-a-connected-app). Not through API tokens |
| Push to the run's branches, open and update its draft pull requests | None. Covered by Start |
| Comment on the run's issue, and move it between Todo and In progress | None. Covered by Start |
| Let the agent continue on a frozen pull request | A person makes it a draft again |
| Mark ready, approve, merge | Always a person, as today |
| Change workflow files | An owner allows it once for the workspace. Off by default |

The pull requests belong to the person who started the run. GitHub does not let people approve their own, so where a review is required, someone else must give it.

## 7. A run from start to finish

`queued → preparing → working → done`, or `failed`, `stopped`, `timed out`. Publishing happens any number of times while working, and once more at the end for anything committed but not yet published.

- **Start:** checks the permission and the sign-in, saves the text to be sent, and moves the issue to In progress. Pressing twice starts one run.
- **Queue:** the API claims work from Postgres, as the pull request worker already does. Defaults: 2 runs at once per installation, 1 per person, 1 per issue.
- **Limits:** 60 minutes in total, 10 minutes without output, plus a cap on turns. Work stage: 4 GB of memory and 2 CPUs across both containers. All can be changed by the operator.
- **Logs:** Claude Code's event stream becomes short entries: what it said, which files it changed, which commands ran, and the end of their output. Long output is cut. Known token formats are hidden, but that is a safety net and not a guarantee. Kept for 30 days. **This is new: Sprout does not store code today, and logs will contain some.**
- **Who can read them:** the starter and workspace owners, and only while they can read **every** repository the run opened, checked with the code host. Being an owner is not enough. Everyone else sees the state, times and starter, and only those pull requests they could already see. The agent's closing summary counts as log, because it can quote private code.
- **Stop:** ends the permission to push first, then sends an interrupt, and a kill after 10 seconds. A push already under way may still finish, and Sprout says so. Branches and pull requests made so far stay, for a person to use or close.
- **Claude's usage limit reached, or signed out:** the run fails with the reason and the reset time if known. It never switches to another way of paying.
- **API restarts:** the run carries on, and the API catches up from its last position.
- **Runner restarts:** it finds its containers by label. In Kubernetes, output may be lost if the runner is away for long.
- **Host or node restarts:** the run fails and can be started again. What was already pushed is safe; an unfinished work stage is not resumed.
- **Uncertain push or pull request:** Sprout looks for the branch and pull request before doing anything again.
- **Afterwards:** containers, networks and tokens go at once. Working files are kept for 24 hours after a failure, then deleted.

**Follow-up work** ("address this review") is a new run that takes over the same branches, with the comments the person selects. Only one run can own a set of branches at a time, and frozen pull requests must be made drafts again first. See [what step 13 settled](#what-step-13-settled).

## 8. Data

All new tables, so migrations stay additive.

| Table | Main contents |
| --- | --- |
| `agent_accounts` | Person, provider, random volume ID, status, kind of account, end date, the runner's ID of an attempt under way. **No credential** |
| `agent_settings` | Workspace, tools image, allowed hosts, branch prefix, whether private-to-public publishing is allowed, whether workflow files may be changed, whether drafts are reviewed automatically |
| `agent_excluded_repositories` | Repository by its host's own ID, so that hiding and showing it again keeps it excluded; who excluded it |
| `agent_runs` | Workspace, kind (work or review), issue, the run and pull request it goes on with, starter, connection, account, state, stage, exact input, whether its drafts are reviewed, the repositories it may open, branch prefix, private mark, end of the permission to push, limits, committer address of its commits, warnings for the starter, reason for ending, request ID, times |
| `agent_run_repositories` | Each repository the run opened: access and visibility at that moment, starting branch and commit, how far the download is |
| `agent_run_branches` | Run and repository, name, the branch below it, exact last commit pushed, whether anyone else has changed it, whether an earlier run made it and where it was then, pull request |
| `agent_run_pushes` | Run, branch, commit before and after, the branch below it, rewritten or not, result or reason for refusal, who settled an unclear one, time |
| `agent_run_events` | Run, sequence number, kind, short text, time |
| `agent_reviews` | For a run that reviews: the pull request's number, the commit, verdict, number of findings, how far posting has got, the host's ID of the review |

Together these keep the audit trail: who started what, where it could push, and every push and refusal. Stacks need little storage: pull requests already record their source and target branches, and gain a nullable stack number from GitHub. Notifications gain a link to a run for *finished*, *failed* and *needs you*, which means relaxing one existing check on that table.

## 9. Screens

**Issue page.** An **Agent** section in the properties column, above Pull requests. It has a **Start work** button, or the current state with elapsed time, its pull requests by repository, and **Stop**. It is absent unless agents are installed, on for the workspace, and the person can access a repository.

**Start dialog.** No repository picker: an optional note; the exact text to be sent with its authors; and what will happen: "Can work in 4 repositories, push to its own branches and open draft pull requests as *name*, without asking again", with the list one tap away. If something is missing, such as a Claude sign-in, it says what and links there.

**Run page** (`/runs/<id>`). State, activity including each push and refusal, and a list per repository of branches and pull requests, with stacks in order.

**Sending an agent back.** From the page of a run and from that of a pull request an agent opened, which shows the last run on it. The dialog lists the open comments, reviews and failing checks to choose from, takes a note, shows the exact text, and says if the pull request becomes a draft again.

**Pull request page.** For any stack, whoever made it: a small list of the layers from top to bottom with their state and checks, and this one marked. The diff shows only this layer. For native stacks the merge button says "Merge this and the 2 below", lists them, and stops if any has changed since the page was read. A frozen agent pull request says so, and how to let the agent continue.

**Pull request list.** Layers of a stack are grouped, with their position, such as "2 of 3".

| Width | Behaviour |
| --- | --- |
| Desktop | Activity beside a 300px column with state, limits, repositories and stacks, like the issue page |
| Under 760px (panel width) | One column. State and actions come first, then activity |
| Phone, under 560px | Stop stays fixed at the bottom with 40px targets. Commands are folded to one line. The dialog fills the screen, with one repository per row. A stack is a vertical list with 40px rows, folded to "2 of 3" until tapped. No sideways scrolling except inside code |

The page asks for new entries every 2 seconds while open. Logs are not among what is [synced](sync.md).

**Settings.** *Account → Agents*: connect and disconnect Claude Code. *Workspace → Agents*, for owners: turn agents on, exclude repositories, set the branch prefix and tools image, and the two risky switches, both off: *publish to public repositories after opening private ones* and *change workflow files*. It also shows the branch protection list and warnings. *Admin → Agents*: runner health, an off switch, current runs.

## 10. Installing it

Three separate consents: the **operator** installs it, an **administrator** turns it on, and a **workspace owner** turns it on for their workspace.

**Compose.** The existing files do not change. A new `compose.agents.yaml` adds the runner, which starts the gateways itself:

```sh
docker compose -f compose.prod.yaml -f compose.agents.yaml up --build -d
```

Only the runner mounts the Docker socket, but **whoever controls that socket [controls the host](https://docs.docker.com/engine/security/#docker-daemon-attack-surface)**. The recommended setup is therefore a separate machine that runs only the runner, gateway and run containers, on [rootless Docker](https://docs.docker.com/engine/security/rootless/), with the API reaching it over an encrypted private connection. The same file works there on its own. One shared machine is fine for a trial, and the docs will say what it risks. Rootless Docker needs cgroup v2 and systemd for the memory and CPU limits; the runner refuses to start work if limits don't apply.

**Helm.** `agents.enabled: false`. When on, the runner and run pods live in **their own namespace with nothing else in it**. Permission to create pods there [effectively includes](https://kubernetes.io/docs/concepts/security/rbac-good-practices/#workload-creation) every Secret, volume and service account in it, whatever the Role says about reading them.

| The runner's Role, in that namespace only | |
| --- | --- |
| `pods` | create, get, list, watch, delete, and patch to end one without deleting its output |
| `pods/log` | get |
| `pods/attach` | create and get, for signing in and for answers to an agent. Which of the two is asked for depends on the version of Kubernetes |
| `persistentvolumeclaims` | create, get, list, watch, delete |
| `configmaps` | create, get, list, delete. What the runner has to remember |
| `networkpolicies` | create, list, delete. One for each private network |
| `secrets` | create, delete. No direct read, but creating pods gives the same access |

There is no ClusterRole and no `pods/exec`. A break-in to the runner therefore reaches the Claude sign-ins and any push token in use, but not Sprout's own secrets, which stay in another namespace. The API keeps having no service account token. The namespace uses the standard *restricted* Pod Security level. Images, limits, storage class and `runtimeClassName` are optional values.

**Network limits are tested, not assumed.** Kubernetes accepts NetworkPolicy even when the cluster's network plugin ignores it. The runner therefore starts a test container of each kind that tries to get out directly, and to reach hosts allowed only to another kind. If one succeeds, agents stay off and the admin page says why. An operator can override that with a setting named for what it does: `allowUnrestrictedNetwork`.

**What commands may reach.** The public internet, unless the operator sets `agents.network.openInternet` to false. Then it is what `agents.network.toolsHosts` lists: the npm registry, or better a read-only package mirror of the operator's own. Sprout does not bundle one. A mirror with a private address has to be in `privateHosts` too, with or without a list.

**Images.** Sprout publishes the runner, the gateway, git and a tools image. The Claude image is built by the operator from a Dockerfile we supply, at a pinned version with automatic updates off (decision 1). Compose does this by itself. Helm users build and push it once per version of Sprout, because it also contains Sprout's own programs around Claude Code.

**Developing Sprout in Sprout.** Sprout's tests need Postgres, and run containers cannot start containers. So the project gets its own tools image, with Node 24, pnpm and a Postgres that starts as a normal user inside the container. I have not tried this yet.

## 11. Testing without real providers

- **Runner contract tests:** one set, run against an in-memory fake, real Docker in CI, and a throwaway `kind` cluster.
- **Fake Claude program:** replays recorded event streams, including failure, usage limit, silence and an endless run.
- **Real Claude Code, fake API:** as in section 3, with an API key that is not real. **The isolation checks there become permanent tests**, including every file `--restricted` still lets it touch, and must pass before the pinned version changes. Those about the sign-in folder are in `apps/runner/src/test/claude.test.ts`.
- **Hostile repository:** tries symlinks, git hooks and settings, planted Claude settings, direct network access, the other container's hosts and reading credentials.
- **Hostile repository, real git:** fetching from it (step 6), and checking and pushing its commits (step 7), with the real programs. The tests of step 4 use stand-ins that run no git, so they only show that those containers never get the working files.
- **Hostile publish requests:** one test for each refusal in section 6, sent straight to the drop box without going through the agent. They include `main`, another run's prefix, a branch someone else made first, a workflow change hidden in a middle commit or a merge, a repository that is read only, excluded or not tracked, tags, odd branch names, damaged bundles, a token that could not be narrowed, and a stopped run.
- **Frozen pull requests:** ready, auto-merge and queued, on the branch itself, on a layer above, and on a pull request the run did not make. Also one that changes during the push.
- **Private to public:** every kind of public write after the mark, opening and publishing at the same moment, a restart in between, and an owner without repository access reading logs.
- **Linked pull requests:** create, change a lower layer, merge the bottom, a commit with a faked author, a failure halfway.
- **Code hosts:** extend the existing stand-in with scoped tokens, git over HTTP and stacks.
- **API:** permissions across users and workspaces, double presses, restarts at every step, uncertain answers.
- **By hand, before release:** a real sign-in kept across containers and renewed, one real run on Compose and one on Kubernetes, and both widths.

## 12. Delivery

Each step is one pull request. There is no supported way to install agents until step 9, and they stay off by default after that.

| # | Pull request | Shows that |
| --- | --- | --- |
| 0 | **Trial, not merged:** real sign-in kept and renewed across containers, a real task with the two-container split, Sprout's tests inside the tools image, a scoped GitHub push, linked pull requests through a merge | The uncertain parts work. **Stop and rethink if not** |
| 1 | Fix merging for existing stacks: show and check every layer. Useful without agents | Nobody merges a lower layer unawares |
| 2 | Tables (already shaped for several repositories and branches), settings and API for turning agents on and excluding repositories | Off by default |
| 3 | Runner interface, in-memory fake, contract tests | |
| 4 | Docker backend, gateway, hostile repository tests | Isolation holds between the containers, with stand-ins for git and Claude Code |
| 5 | Claude sign-in and account page | Subscription sign-in ships with the first release (section 2) |
| 6 | Fetch and work stages, queue, limits, stop, recovery | A run survives restarts. **Real git** fetches a hostile repository without running anything from it |
| 7 | Drop box, check and push, `actForRun`, freezing, draft pull request | Every refusal in section 6 holds. **Real git** checks and pushes hostile commits without running anything from them |
| 8 | Issue section, start dialog, run page with log access, protection warnings, notifications | |
| 9 | `compose.agents.yaml`, admin page, docs | **Usable with Compose**: one repository, one branch |
| 10 | Kubernetes backend and Helm values | **Usable with Kubernetes**, to the same extent. A standard setup, not specific to any cluster |
| 11 | Several repositories in a run, with the private-to-public rule | Every public write is covered |
| 12 | Linked draft pull requests and *sync* | **First release**: everything above, with Compose and with Kubernetes |
| 13 | Follow-up runs that keep the same branches | A follow-up adds to one pull request, and never overwrites anything |
| 14 | GitHub's native stacks, after a trial of their API | |
| 15 | [Codex](#codex) | The same limits hold for a second program |
| 16+ | Forgejo, GitLab, triage and summaries | |

### Trial results, 23 December 2026 (local parts)

The two-container split worked with a real sign-in on Docker Desktop, and Sprout's typecheck, lint, tests and build passed in a locked-down tools container. One small task per setup, so timings say little. Changes this requires:

1. Take the changed-file list from git, not Claude's edit events: it can edit through shell commands.
2. Give both users a shared group, setgid folders and umask 002.
3. Treat the command server as untrusted. Repository code can read its password, so it must unlock nothing else; better, run the server as a separate user.
4. If the image uses Node 24, allow Claude Code's install script by name.
5. The tools image needs Node 24, git, CA certificates, Postgres 17, pnpm's native program, Python (preferably) and writable, executable `/tmp` and home folders.

Not tested: sign-in renewal or sign-in through the gateway, stopping and restarting runs, long tasks, hostile repositories, the open, publish and sync tools, Linux or rootless Docker, Kubernetes, and anything on GitHub.

### What step 4 settled

- **A gateway for each private network, not one for all.** Fetching, working, each push and each sign-in get a network and a gateway of their own. One that is broken into then knows only its own passwords, and a restart of one ends one run. The runner reads the agent's requests from the gateway's output and writes answers to its standard input, so nothing on the network can answer them.
- **The runner keeps no files.** What it must remember (a stop, an answer, why a stage was ended) is in the labels of small empty volumes, because the labels of a container cannot change later. A push container stays until the run is removed, which is what prevents a second push.
- **Fetching never mounts the working files.** It holds a token, and those files are hostile. It writes the clean copy, and the tools container can only read that.
- **The runner's own check cannot prove that no name lookup leaves.** It reports a container that gets any answer, even that a name does not exist. But an error or silence can also come from a server that did receive the question. What shows that nothing arrives is a test: a name server that records what it is asked sees questions from an ordinary network and from the host, and none from a run's network. That holds for the Docker versions the tests run on, and is not repeated on each installation.
- **The outer network is checked before each use.** The runner takes one that is already there only if it carries the runner's label and still keeps gateways apart. It also refuses Docker Engine before 28.
- **Output is measured as it arrives**, in bytes and without waiting for the end of a line. An agent that prints too much is ended at once.

Left to later steps: the real programs (5 to 7; signing in is done), real git against a hostile repository (6 and 7), the check before a push and the commits in the drop box (7), and a limit on disk space, which Docker cannot set for ordinary volumes.

### What step 5 settled

- **Claude's file tools do not follow a planted link to the sign-in folder.** Tested with the real Claude Code 2.1.357, the flags of section 3, a dummy sign-in and a stand-in for Anthropic's API. Reading, writing, editing and searching were refused for links to the file, to the folder, through another link and through `/proc`, and also when the link took the place of a file it had just read. It says why: the path leads outside the working directory. Included files in `CLAUDE.md` and the repository's hooks and MCP servers brought nothing out either. These are permanent tests.
- **A link swapped in the middle of a call** was tried by hand and is not a permanent test: 750 reads and 750 writes while another container kept exchanging the file and the link. None got through, and Claude Code reported that the path had changed after its check. That is good evidence, not proof.
- **Claude Code keeps a record of each run in the sign-in volume**, including the text the agent wrote to files. So the clearing of that volume before each run (section 4) matters for private code too, and step 6 should also do it afterwards.
- **`claude auth status` names the end of the sign-in**, so nothing has to read the credential file.
- **Signing in uses two hosts:** `platform.claude.com` and `api.anthropic.com`. That was seen with a made-up code, which Anthropic refused. A sign-in that succeeds may need more, and what signing out uses was not looked at.
- **The API reaches the runner over plain HTTP with a shared secret**, and only for the calls it needs so far. On another machine that connection has to be encrypted (section 10).

### What step 6 settled

- **What a run needs of a repository.** It has to be on GitHub, connected through the installed app, and the starter has to be able to change it. The token to fetch with is made for that repository alone and can only read its contents. A workspace that is connected with a pasted token cannot use agents, because that token cannot be narrowed.
- **The API remembers nothing outside Postgres.** Each look at a run asks the runner how things are and takes the next step from there, so a step whose answer was lost is not done twice. An instance claims a run for half a minute at a time and keeps renewing that. If it is killed, another goes on after that.
- **The limit on total time is for the whole run**: fetching, working and whatever lies between them, from the start of the first stage. That moment is kept in a label of the working files' volume, so neither a restart nor a new stage starts it again. A stage that would start after it is refused, and the run has then timed out. Waiting for the account and setting up take time too, so it is checked again right before each of the containers that do the work starts: the one that fetches, the command server and the agent. The one that fetches and the agent are also checked before they get their input. Helpers are not checked: the gateway, and the short jobs that prepare volumes, clear the sign-in or list the changed files. They can still start after the limit, but do none of the agent's work.
- **A run that was stopped or removed can never start again.** The note that says so, an empty volume, is the one thing that stays after a run is removed, and it stays for good: an instance of the API that hung can send its start at any later time, and without the note that would be a new run with a full hour. It is also left for a run the runner has never seen, whose first start may still be on its way. **So these volumes grow without limit**, by one for each run that got as far as the runner. They hold no data, only labels, but Docker lists them all. Do not prune them, for example with `docker volume prune --all`: without its note, a late start counts as a new run again. Clearing them up safely is not solved yet.
- **A stop after a failure is not left to chance.** The files of a failed run are kept, so its end is saved together with the fact that the runner still has to be told to start nothing more in them. That is tried again, also by another instance, until the runner confirms it, however long the files are kept. Until then a start that was held up can still get through, and the stop then ends it. All other runs are removed at once, which includes the stop and is tried again in the same way. So is a run that was deleted, such as with its workspace: which runs the runner may know is kept in a table of its own, `agent_runs_at_runner`, from before the first start until the runner has confirmed the removal.
- **The starting commit is fixed once**, by whoever holds the claim at that moment. An instance that hung and was replaced can no longer change it.
- **If the runner or the code host stays away for 15 minutes, the run is given up.** The runner removes it, and ends what still runs, once it can be reached again.
- **A run also ends when its reason to exist does**: the starter leaves the workspace, agents are turned off there, or the repository is excluded or no longer shown. That is checked every few seconds.
- **The list of changed files comes from a container of its own, after the work has ended.** It has no network and no credential, and can change nothing. It uses the settings and history of the clean copy and never looks at the agent's `.git` folder, whose settings can name programs to run. There is no list while the work goes on.
- **The command server runs as the same user as the commands.** Without privileges it cannot be another one, so repository code can take its place, as the trial warned. It then can lie about what commands did and nothing else: Claude Code uses only the one tool it was allowed, and the server's token opens only that server.
- **Claude Code is not silent while a command runs**: it prints a sign of life every 30 seconds. So the limit on silence does not catch a command that hangs. Commands therefore have a limit of their own, nine tenths of the one on silence.
- **Claude Code does not end during a command when interrupted**, or not always. The kill after 10 seconds is what ends it.
- **The sign-in volume is cleared by a container before and after each run**, also after a kill or a restart of the runner. `.claude.json` is not simply kept, because it mixes who is signed in with records of what was done: only five named fields stay. No conversation is saved in the first place.
- **The gateway has to say how it wants its password.** Git sends one only after an answer that names the method. The stand-ins had not needed that.
- **A fetch is limited in what it prints and in the size of the repository**, 2 GB by default. All of it arrives as one file, and that is a limit Docker can set. The working files still have none.
- **Submodules and Git LFS are refused when fetching.** So is history with damaged objects, except for three mistakes that old programs made often.
- **The reason a run ended is in Sprout's own words**, because everyone who can manage the run sees it. What Claude Code said about it is in the log.

Left to later steps: a tools image chosen by the workspace, which the setting of step 2 has room for but nothing uses.

### What step 7 settled

The details are in [agents-publishing.md](agents-publishing.md).

- **Where agents may publish is a list in the code, not a setting.** It is on for github.com and public repositories since the owner decided on 24 December 2026 to [go without the trial](agents-publishing.md#the-provider-trial) with the real GitHub. Everywhere else agents are not offered to publish, and a request that repository code makes up is refused.
- **`actForRun` gives an actor that can change two things:** open a draft and edit a title, description or target, in one repository that the run has opened. It reads only the few things publishing asks about that repository. Everything else is refused where requests are sent, whoever asks and whatever they say the request does. It reads from the database before each change whether the run still goes on.
- **The agent never sees the full name of its branches.** It commits to local branches with short names, and the command server adds the prefix. It also publishes what is committed when Claude Code ends. That has to happen before the run is over, because afterwards nothing may read the agent's `.git` folder but the checks.
- **Commits have GitHub's private address of the starter as committer**, fixed when the work starts. A name that changes later does not matter then.
- **A push can outlive the API, the runner and the run.** Each of them can find out later how it ended, and none makes it again. Where nobody can, a person has to look (see [Settling an unclear push](agents-publishing.md#settling-an-unclear-push)).
- **Checking needs memory.** Its working space is limited by Docker only where it is kept in memory, so the host needs up to 2.6 GB for a moment.

### What step 8 settled

- **Access to a log is asked of the code host again and again**, as the person who reads, for every repository the run opened. A yes holds for 30 seconds, because the page asks every 2. A no is never kept, and takes away what the page had already shown. A repository that the workspace no longer shows cannot be checked, so nobody can read that log any more.
- **Names of branches count as log**, because the agent chose them. Everyone else in the workspace sees the state, times, starter, repository and those pull requests that Sprout shows them anyway.
- **What is not known about a branch's rules is a warning, too.** GitHub shows rulesets to whoever can read the repository, but the older branch protection in detail only to administrators. So only a ruleset that asks for pull requests counts as protected. Bypasses and what CI may do are not looked at, and the settings page says so.
- **The text that is sent does not change while someone reads it.** The page asks for it once. If the issue has changed when they press Start, they see the new text, and the warning about the branch stays beside the news.
- **A stop cannot interrupt a push that is under way**, and the dialog, the page and the log say that.
- **The starter hears of a run that ended**, unless they or an owner stopped it. It *needs you* if the sign-in has ended or a push is unclear. There is no news yet while a run is still going on.

Left to later steps: settings for the branch prefix and the tools image, which have columns but no page (that for allowed hosts is not used: the operator decides, see decision 6); the operator's own limit on time, which the runner does not tell, so the page names the usual 60 minutes; saying on a pull request's page that it is frozen; and knowing whose account a deleted run was to use. `agent_runs_at_runner` does not say, so changing any sign-in first has the runner stop every deleted run it has not yet confirmed as removed, also those of other people. That is safe, but one that cannot be stopped holds up everyone's changes. Keeping the account in that table would avoid it, and needs a migration.

### What step 13 settled

Built before steps 9, 11 and 12, and so without *sync*.

- **A pull request that is ready for review becomes a draft again.** Agents still push to drafts only, so nothing else about freezing changes. Whoever sends the agent back is told, and the same press of the button makes it a draft, as themselves and with a record like any other action of theirs. Nothing starts if that fails. If the run cannot be saved right after, the pull request stays a draft. Automatic merging, a merge queue, or another ready pull request with the same branch are never undone for them: the dialog says what is in the way.
- **A follow-up only adds.** It takes the branch as it is when it is fetched, with whatever people have added, and can never rewrite it, not even commits of the run before. It publishes to that one branch. Other branches of a stack are fetched, so that their commits cannot get into this one, but they do not move.
- **A pull request into a fork may get the commits too.** Sprout cannot find those, so the dialog says it before anything starts. See [pull requests in other repositories](agents-publishing.md#pull-requests-in-other-repositories).
- **If someone pushes while it works, it can publish nothing more**, because there is no *sync* yet. What it had not published by then is lost, and an agent has to be sent back again.
- **The title, the description and the target stay.** People may have changed them.
- **Whoever can change the repository can send an agent back**, also to a pull request that someone else's run opened. It then works with their accounts.
- **It is told** the pull request, the issue, unresolved comments on lines, reviews with a text, other comments, and failing checks with what they say. For a job of GitHub Actions that is the end of its log. Resolved comments are left out. Nothing remembers what an earlier run dealt with, so it is told to look at the code first.
- **All of that is untrusted.** Each line is quoted, characters that cannot be seen are taken out, known tokens are hidden, and it is cut to a size. The person sees the exact text and can leave out any part. **What someone outside the repository wrote is left out unless they tick it**, because anyone can comment on a public repository. None of this makes a hostile comment harmless. What does is what a run can do at most: add commits to one draft, which a person then looks at.
- **Logs are kept at another address than GitHub's own**, so reading one follows a redirect there. It gets no token, and the rules for private addresses hold for it too.
- **It counts from the commit where the first run began**, and inherits the mark of having opened a private repository.

### What step 10 settled

- **A new pod is not shut in at once.** In the test cluster a pod could reach the internet, the cluster's API and its name server for the first tenths of a second, although a policy forbade it. So an init container holds each program back until its limits work and its gateway can be reached. If that does not happen, the program never starts.
- **That something cannot be reached proves no limit.** It can be down, or the pod's network not ready. So the chart runs a control: one program with two ports, which lets anyone in. Every pod may go to the first port, and only gateways to the second. A program starts only after its pod has reached the first port, then neither the second nor known addresses in the cluster, then the first again, twice in a row. The gateway of the same private network has to reach the second port before, which shows from another pod that it is there. This shows that the pod's own outgoing limits work. That each address on the internet is blocked follows from the same policy, and is not tried for each pod.
- **What shuts pods in outlives the chart.** Pods of a run go on without the runner, so Helm keeps the policy that shuts all in, as it keeps the namespace. All other policies only open something, so they can go at any time.
- **What a killed runner leaves is cleared up by the next.** It deletes the Secret of every pod it finds. A pod cannot start without its Secret. So nothing was handed over if there never was one, which shows because an empty one can be made in its place, or if Kubernetes says that the pod ended before its program started. Then the note that work or a push had begun is taken back, and it can be tried again. In every other case it counts as begun. A volume that was not made yet is made at the next start.
- **Policies by run, not only by kind.** Fixed policies cannot tell the pods of one run from those of another, so the runner adds one for each private network. That is why its Role covers `networkpolicies`. It gains nothing by it: whoever can create pods there can already make one that counts as a gateway. The policy that shuts everything in belongs to the chart, so one that is missing or late never opens anything.
- **Much of the wait before an agent works is pods starting**, seven for each run: a gateway and the fetch, then two short jobs for the account, another gateway, the tools and the agent. All but the gateways also wait for their network limits. That takes two seconds or more wherever the network plugin drops what it forbids, because the wait has to see two attempts in a row run out of time. The jobs for the account run while the gateway and the tools start. The agent still starts only once the account was checked and cleared.
- **The runner's own test of the network counts for an hour**, and whatever starts after that waits for a new one. So opening the start dialog, or the account page while nobody is signed in, has the runner begin it early if it is due. It still has to end well before anything starts.
- **Pods end without being deleted**, by moving their deadline, because deleting one deletes its output. The same deadline ends a run that is over its time while there is no runner.
- **Pods can vanish at any time**, for example when a node is emptied. How a stage ended, and what a push did, is therefore kept in ConfigMaps. A push whose token may have been handed over is never tried again: if its pod is lost, the result is *unknown*.
- **Output is kept only to a size**, 10 MB for each container unless a node is set up otherwise. A cursor is therefore a time and not a count.
- **No lookup of names in the cluster.** Each pod is told the addresses of its gateway and tools.
- **Only the operator can limit the processes of a pod**, with `podPidsLimit` on the node. A pod cannot read that limit, so the runner tries it out: one pod starts processes until it gets no more, and while it keeps them another of the same user on the same node must still get its own. That tests one node, not all. A limit on the user, as a container can set for itself, is shared by all runs on a node, so one run could use it up for the others. It is only used if the operator accepts that.
- **A container that runs out of memory is ended as a whole**, so a command that does so ends the run.
- **Errors that programs print are dropped** where their output is read by the runner, because Kubernetes mixes the two.
- **Images are fetched beforehand**, by a small pod on every node. A pod has two minutes to start, because whoever pressed the button waits for it, and a first download can take longer. A wrong image also shows when it is installed and not when someone signs in.
- **The runner keeps testing the cluster until it passes**, and then says so in its log. Just after the installation the first test can come too early.

### What step 11 settled

- **There is no picker.** The dialog lists what the run could use, and the starter agrees to all of it: each repository that the workspace shows, agents are not kept out of, and the starter's own account can read. The list is saved with the run. One that the workspace adds later is not part of it, and all other conditions are asked anew when the agent opens one.
- **With exactly one, nothing has changed**: it is fetched before the work, and *open* is not offered. With several nothing is fetched up front, and the agent is told their names, which are private or read only, and to open only what it needs.
- **A run acts with one account.** Someone can use different ones in different repositories. Then the run uses the account they use in most of them, and the dialog says that the others are left out.
- **A repository that cannot be asked about holds up the start.** Only a clear no from the code host leaves one out. Otherwise the list would depend on how the code host is doing at that moment.
- **Opening goes through the same queue as publishing**: one request at a time, under the claim on the run. That is the "one lock per run" of section 6. A push to a public repository is over before a private one is opened, and whatever comes later sees the mark.
- **The mark, the record and the exact commit are saved together, before the runner is asked to fetch.** If the API ends in between, the same commit is fetched again. If a download fails the mark and the record stay, because a part may have arrived, and the agent can ask again.
- **Whoever reads the log needs access to every opened repository**, those with a failed download included. Access is checked again after the entries were read, because the agent can open one in between.
- **If a repository is excluded or hidden after it was opened, the whole run ends.** Its code is in the container by then. If it was only offered, the agent hears a no and the run goes on.
- **A push of which nobody knows how it ended holds up publishing in all repositories** of the run, not only in its own.
- **What was tested, and how:** the API with stand-ins for the runner and GitHub, and the command server's *open* with real git outside a container. The tests with real containers are written, but have not been run: there was no Docker where this was built. *open* has not been tried on Kubernetes either.

Left to step 12: links between the pull requests of one run, and *sync*.

### What the first run on a real installation changed

Its commands could not reach anything, for two reasons:

- **The chart allowed no host at all.** The runner for Docker allowed the npm registry unless told otherwise, but the chart passed on its own empty list. The gateway then rightly refused the registry too.
- **Node's own `fetch` ignores the usual variables for a proxy.** So corepack, which uses it, looked up the registry itself, and in that container no name can be looked up. Node goes by the variables if `NODE_USE_ENV_PROXY` is 1, from versions 22.21 and 24 on. A tools image with an older Node still needs another way to get pnpm or Yarn.

With that came decision 6 as it is now. Only a host that a container has on its own list can have a private address, so commands do not get to a code host in the operator's network that fetching may reach.

- **Only IPv4 and TCP.** A host that has only IPv6 cannot be reached, and neither can anything over UDP.
- **A program has to know about the gateway.** Those that ignore the variables, such as `ssh`, find no way out. Git works over http and https.

### Working with the issue

Built for SPR-70. An agent can comment on the issue its run was started from, read new comments there, and change its status.

- **It gets three requests and no access.** `comment`, `read_comments` and `set_status` go the same way as *publish*: from the command server to the gateway, and from there the API collects them. There is no token, and nothing in the containers can reach Sprout. That is why it does not get Sprout's MCP server.
- **A request cannot name an issue.** The API takes it from the run's own record. A request that names one is malformed, and the runner turns it down. A comment to reply to or to read on from has to be on that issue. So repository code, which can send these requests too, reaches nothing else.
- **Of the fields, only the status can change, and only between Todo and In progress.** These are categories: the issue gets the first status that the workspace has in it. *Done* is for people, after they have reviewed the work. If a person has put the issue in Done or Backlog, the agent cannot move it from there. The title, the description, the assignee, the labels and all else stay as they are, because the text is what the agent was told to do.
- **A comment is marked by a column, not by its text.** `issue_events.agent_run_id` names the run, and the actor is the person who started it. The page says *Agent for Ada* with a sign of its own, and links to the run. The API, the inbox and the text that a later run gets say it too. Nothing that anyone writes can add or remove the mark.
- **The starter is told as well.** Otherwise nobody hears of their own comments, but these can be questions to them.
- **Comments are read when the agent asks**, and it is told to look before it finishes. It gets those by others since the run was started, or those after one it names. Each line is quoted and cleaned, as [in a follow-up run](#what-step-13-settled), and long ones are cut. **No person has looked at them first**, unlike the text at the start. As everywhere, the defence is what a run can do at most.
- **A comment never starts an agent, and does not wake one that has finished.** Starting takes a person who has seen what it means and whose account pays (section 6). Otherwise anyone who can comment, also with an API token, could spend someone else's Claude plan and push in their name. What was said is not lost: the next run on the issue, or on its pull request, is sent all comments with their IDs and can reply to them.
- **Only runs with public repositories may comment.** Everyone in the workspace can read comments, and so can anyone on the internet if the project of the issue is public. Repository code can send comments itself, so the API refuses them until a repository is open, and whenever any repository offered or opened is not known to be public. Even unopened offers disclose names in the prompt. Follow-ups inherit this restriction independently of the publishing settings. Each issue request checks and locks workspace membership.
- **30 comments and changes of status for each run**, because each can end up in inboxes. Each write result is saved even if nothing changed or it was refused, so retries cannot undo later human edits.
- **The summary at the end is the agent's own.** It is told to write one, with links to its pull requests, which *publish* now answers with. Sprout does not write one in its place if it does not, such as when it ran out of time. The last thing it said counts as log, and is not for everyone.

### Codex

Built for SPR-77. Codex is optional: whoever runs the installation builds its image and names it. Claude Code stays required. The runner, the git stages, publishing, the hidden secrets in logs and the screens are the same for both. What differs is this.

- **Codex gets none of its own tools, and no files.** It has no setting that keeps them inside one folder while its sign-in stays readable to itself, and that sign-in is in the same container. So all of them are turned off by name, and the container has no working files. Everything goes through the command server in the other container, as commands do for Claude. The tests with the real Codex check what the model is offered, and have to pass before the version changes.
- **For a review the command server only reads.** It then has three tools: read a file, find files, and search. None starts a command, writes, or follows a link out of the folder. Git is told which repository it is about and never looks for one itself, because a folder of a pull request can be laid out like a repository whose settings name a program to run.
- **Signing in with a ChatGPT plan** uses `codex login --device-auth`: the page shows OpenAI's link and a code to enter there, and nothing is pasted into Sprout. The other way needs a browser on the same machine. Device codes may first have to be allowed in ChatGPT's security settings.
- **A key of the OpenAI API** goes through Sprout to `codex login --with-api-key` over standard input, like Claude's code, and is not saved or logged on the way. Codex does not try the key, so a wrong one only shows in the first run.
- **The sign-in is a file in a volume of its own**, one for each person and program, not encrypted. The rest of the volume is deleted before and after each run. Codex renews a ChatGPT sign-in by itself and does not say when it ends, so Sprout cannot warn ahead of it. A new attempt to sign in first deletes the sign-in that is there. Codex only looks at the file, so one that OpenAI has rejected would otherwise pass for the result of an attempt that is cancelled.
- **It reaches three hosts:** `chatgpt.com`, `auth.openai.com` and `api.openai.com`. The one for its statistics is not among them.
- **Codex has no limit on turns**, so the program around it counts them and ends it.
- **Each run names its agent and model.** Starting, sending back and asking for a review offer the choice. Sending back suggests what the run before had. An automatic review uses the agent and model of the run that wrote the drafts, because its starter agreed to those accounts. The model is free text with suggestions, because new ones appear more often than versions of Sprout.
- **OpenAI's terms were not reviewed** as section 2 does for Anthropic. Whoever runs Sprout for other people has to do that.

Not tried: a finished sign-in with a real ChatGPT plan, its renewal during a run, a real answer from OpenAI, and how well Codex works with only these tools.

### Starting from a connected app

Built for SPR-117. How it is used is in [the MCP guide](mcp.md#starting-agents); the code is `apps/api/src/agents/app-starts.ts`.

- **The assistant is not the person.** It reads text that anyone may have written. So a code that the assistant gets and hands back would prove nothing. Sprout asks through the app's *elicitation*: the question, and what has to come back with the answer, pass between Sprout and the app and are never shown to the model. An app that cannot ask cannot start anything.
- **What this rests on:** the app itself. It holds the token, so one that is dishonest, or is set up to say yes to everything, can answer for its user. That is why starting is a permission of its own, off by default.
- **The permission is a column of the app's grant, not an OAuth scope.** An app could ask for a scope, and people agree to what they are asked. It is read with each request, and once more in the transaction that saves the run, together with the membership of the workspace.
- **The rest of the API stays closed.** `asRunStarter` marks a copy of who is signed in, and only `app-starts.ts` makes one. The routes for agents and for acting on pull requests still need a browser session, also for an app that has the permission.
- **A preview keeps no text of the issue,** only what was asked for and a hash of everything the person agrees to: the exact input, the accounts, the repositories and the settings. That is made anew before the question and after the answer. Then `startRun`, `startReview` and `startFollowUp` do their own checks, as for the web app.
- **The preview's id is the run's `requestId`,** which is what keeps a repeated start from being a second run.
- **The person does not see the whole text that is sent,** unlike in the dialog. It can have 200,000 characters. The question says who wrote it and shows the instructions in full, and the assistant gets the beginning of the text to show.

## 13. Decisions for the owner

**3, 4, 6, 10 and 11 are decided.** The others are recommendations and still open; 12 is new.

1. **Who supplies the Claude Code image?** *Recommend:* operators build it from our Dockerfile, and Sprout does not publish one. That avoids distributing it, but operators who host it for others still need to accept Anthropic's Commercial Terms. Publishing an image is easier for Helm users, but makes the project the one distributing it.
2. **Two containers for each work stage?** *Recommend:* yes. One container is simpler and gives Claude its normal shell, but repository code could then read the Claude sign-in. The cost is that Claude works through a less familiar command tool. The trial should measure that.
3. **Decided: a run acts without an open browser**, for as long as it lasts, only on its own branches and its own pull requests, in workspace repositories the starter can access.
4. **Decided: it pushes as often as it wants without asking**, under the workspace's branch prefix. It can open pull requests, in several repositories and as stacks, native ones later. Sprout never merges, approves or marks ready for it. CI running before review is an accepted risk; section 5 says what that means for `main`.
5. **Whose name is on the pull request?** *Recommend:* the person who started it, marked as made by an agent. Using the app's name would let the starter approve it, but breaks Sprout's rule that the workspace connection only reads.
6. **Decided: commands can use the internet.** On 24 December 2026 the owner replaced the earlier recommendation, a package mirror or the npm registry and nothing else. The tools container reaches every public address, and nothing on a private network, in the cluster or of another run. **The price is that any code the agent can read can now be sent out**, by repository code, by a dependency, or by an agent that was tricked. An operator can go back to a list. All other containers keep theirs.
7. **Are logs kept for 30 days, readable by the starter and owners who can access every repository involved, acceptable?** *Recommend:* yes, with a setting for the length.
8. **GitHub only in the first release?** *Recommend:* yes.
9. **What if a person pushes to an agent's branch?** *Recommend:* the agent may add to it but no longer rewrite it. Letting it rewrite keeps stacks tidy more easily, but could lose the person's work.
10. **Decided: a run that has opened a private repository can't publish to a public one**, unless a workspace owner turns that rule off.
11. **Decided: agents may change workflow files only where a workspace owner turns it on.** Off by default, with guidance on protecting `main` and secrets.
12. **What if a repository's main branch isn't protected?** *Decided by the owner:* warn clearly, but let agents work. Refusing is safer, but would shut out private repositories on GitHub's Free plan, which can't have protection at all.

SPR-57's other questions: credentials are **per person**, never per workspace. Both a subscription and API billing work, through Claude Code's own sign-in, but not a pasted OAuth token. Agents **do not** get Sprout's MCP server at first, because its tokens can do everything the person can, including deleting issues.

## 14. Not verified

- A real sign-in: finishing it from the account page, keeping it across containers, renewing it, and doing so through the gateway. The page and the gateway were tried up to the point where Anthropic refuses a made-up code. The same goes for API billing, and for signing out with Anthropic's confirmation.
- How well Claude works without its own shell tool. The tests of step 6 run the real Claude Code, but a stand-in for Anthropic's API tells it what to do.
- What Claude Code prints when a real plan reaches its limit or a real sign-in ends. The tests use answers made up from Anthropic's documented errors and the headers the program looks for.
- That the five fields kept from `.claude.json` are all that a real sign-in needs. For a plan the credential is in the other file, which is not touched.
- Renewing a sign-in during a run.
- A restart of the Docker host itself. The tests kill every container of a run while the runner is away, which is what it finds afterwards.
- Any of this on Kubernetes, on rootless Docker, or on Docker for Linux. The shared group works on Docker Desktop and in CI. On Kubernetes, two pods sharing one volume on one node depends on the storage class.
- Publishing to the real GitHub, including whether it accepts an all-or-nothing push with these conditions. The tests push with real git to a server of their own.
- Kubernetes beyond one local `kind` cluster with a single node and stand-in programs: other network plugins, a plugin that is really slow (the tests imitate one with a policy that lets a pod out for a while), several nodes, storage that is attached over the network or sets the group of its files, gVisor, and how long output lasts on a busy node. The runner's own network check runs on every installation.
- Finding every pull request that contains a branch, including one opened from a fork's branch into its parent repository.
- What Sprout can read about a repository's protection with the permissions it has. "Can't tell" is shown as a warning.
- Whether draft pull requests are available on private repositories on every GitHub plan. Without drafts, agents can't publish there.
- GitHub's stack API with this app's tokens, and its automatic rebase. What is said here comes from GitHub's documentation, not from a trial.
- How well Claude uses the tools for the issue: whether it comments when it should, and not too often.
- Whether agents make good stacks. They may split work badly or lose their way in rebases.
- GitHub's scoped token used for a git push, how long it lasts (its end time may be empty), and whether it can be cancelled without ending the person's main sign-in.
- Git pushes on GitLab and Forgejo.
- Reading checks, their logs and who belongs to a repository from the real GitHub for a follow-up run. The tests use stand-ins made from its documentation. Without the permission to read them, the dialog shows a check without what it says, and the text says that some may be missing.
- Large repositories, Git LFS and submodules. The last two are refused in the first release.
- Claude Code changes quickly. The version is pinned, and the isolation tests must pass before it moves.
