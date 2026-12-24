# Publishing an agent's work: how the parts fit together

The core of step 7 in [the design](agents-design.md#12-delivery): the drop box, the checks on commits, the push and the draft pull requests. **Nothing calls it yet, and it is switched off:** without [the provider trial](#the-provider-trial) it makes no token and sends nothing, whoever calls it. It was built beside step 6, and [a list below](#left-to-connect-once-step-6-is-in) says what is left to connect. The rules themselves are in [section 6 of the design](agents-design.md#6-git-access).

## The parts

| Part | Where | Does |
| --- | --- | --- |
| Drop box | `apps/runner/src/gateway/drop-box.ts` | Keeps the agent's commits as a file until they are checked |
| Check | `apps/runner/src/git/check-commits.ts`, started by `check.ts` | Applies the rules to every new commit. No token, no network. Hands over a new pack and a list of commits |
| Push | `apps/runner/src/git/push-commits.ts`, started by `push.ts` | Pushes from a fresh repository, all or nothing |
| Git settings | `apps/runner/src/git/git.ts` | The only settings git gets in both |
| Decision and pull requests | `apps/api/src/agents/publishing.ts` | What may be pushed, freezing, opening and updating drafts. `publish` runs all steps in order |
| Token | `apps/api/src/agents/push-token.ts` | Makes a token for one repository, checks what GitHub made, and asks GitHub to cancel it afterwards |
| Switch | `apps/api/src/agents/provider-trial.ts` | The code hosts where publishing has been tried. Empty |
| GitHub | `apps/api/src/connections/providers/github-publishing.ts` | The few requests this needs. Merging, approving and marking ready are not among them |

## Which part refuses what

| Refused | By |
| --- | --- |
| Everything, at a code host that has not been tried | Decision and token |
| Everything, while it is not known how an earlier push ended | Decision |
| A repository that is a fork or has forks | Decision, also when no commit is new, and again before a pull request is opened or edited |
| A run that ended, a starter who lost access, a repository that is excluded, not opened or read only | Decision |
| A branch outside the prefix | Decision, input check of the runner, check and push |
| A tag, or deleting a branch | Input check of the runner, check and push. Only full `refs/heads/` names and commits are ever pushed |
| A branch that exists already, or moved | Decision, then push: a look at the branches and a lease on each |
| Rewriting a branch that others changed | Check and push |
| A frozen pull request | Decision, and again before a pull request is edited |
| Commits of an upper layer in the branch below | Check |
| History from before the starting commit | Check |
| Workflow changes, in any commit | Check |
| Private to public | Decision, and again before every write to a pull request |
| Another committer **email**. The committer's name, and everything about the author, is free text and proves nothing | Check |
| Submodules and Git LFS, in any commit, by the same rule as when fetching | Check |
| Too much of anything | See [Limits](#limits) |

## Who made a branch

A run owns a branch only if it made it. So **Sprout calls a push done only when git got the code host's answer to that very push.** If the answer is lost, it looks at the branches:

- **None has moved:** the run may try again. If the first push still arrives later, the branch is not where Sprout recorded it, and counts as someone else's.
- **Anything else, even if every branch is at the right commit:** the outcome stays unknown. Someone else can have pushed the same commit first, or deleted the branch and made it again. No branch is recorded, no pull request is opened, and `hasUnclearPush` refuses every later request of the run until a person has looked.

The price is that a lost answer stops a run although the push most likely arrived.

## Pull requests in other repositories

A frozen pull request has to be found wherever it is. One from the run's branch can also go into another repository, but only within the same family of forks. GitHub documents no reliable way to find those from the branch, and private forks can be invisible to the starter. **So agents cannot publish to a repository that is a fork or has any fork**, or where GitHub does not say. That is read again each time. This is a look and not a lock: a fork made after the last look, such as during the check and the push, is only noticed at the next one. It shuts out many public repositories. To lift it, someone has to show that GitHub lists such pull requests completely.

## Limits

Commits can be small to send and costly to look at. Reaching a limit is a refusal, except in a push that has begun, where the outcome is unknown.

| What | Limit | By |
| --- | --- | --- |
| Bundle, and the pack that is pushed | 100 MB each | Drop box and check |
| Files in the drop box | 3 waiting, 500 MB together, also after a restart | Drop box |
| Receiving one file | 5 minutes | Drop box |
| Commits, and objects in all | 5,000 and 200,000 | Check. The objects before git reads them |
| Checking | 5 minutes in all | Check: git is ended, and nothing is handed over |
| Pushing | 5 minutes in all, with the code host's answers | Push |
| One file that git writes | 200 MB | Check and push, with `ulimit` |
| Working space of a check | 1 GB, looked at between steps. One step can go over it by its files of up to 200 MB | Check |
| Packs kept for a run | 200, and 500 MB together | Check. The run can then publish nothing more |

Memory is not limited here. That, a hard limit on `/tmp` and an end to the whole container are for the backend to set (below).

## What building it showed

- **A refusal from git is not proof that nothing was pushed.** When a connection that git uses again breaks off, curl sends the whole push a second time without saying so. The host refuses the second one, although the first has moved the branches. So no connection is used twice, and after a refusal the push looks at the branches once more.
- **Git calls a branch up to date if it is already at the new commit, whatever the lease says.** A branch that someone else has just made there would pass for the run's own. The push therefore looks before it pushes, and does not claim a branch that turns up in between.
- **A commit can claim a text encoding that turns another committer's address into the allowed one** in what git prints. The check reads the bytes of the commit.
- **An ID of only zeros means "nothing" to git**, and pushing nothing deletes a branch. The runner's input no longer accepts it.
- **The clean copy never gets what was pushed.** Later checks know those commits from the packs of earlier ones, which therefore have to stay until the run is removed.
- **What belongs to an upper layer is decided from Sprout's own records.** The API sends them along in `above`, also for branches that do not move now, and for those that the request puts a new layer under. Whether their commits were fetched since makes no difference. Only what the starting branch has belongs to nobody.
- **The same person can open a pull request by hand from the run's branch.** So Sprout saves a random ID before it asks for a draft, and writes it at the end of the description. One without a saved number is only taken for the run's own if it still ends with that ID. Any other is left alone.

## The provider trial

`provenHosts` in `provider-trial.ts` is empty, and both `publish` and `withPushToken` refuse a host that is not in it. There is no setting for it. Adding `https://github.com` is a change to the code, to be reviewed with the results of all of these, tried with a throwaway account and repository:

1. GitHub narrows a person's token to one repository and *Contents: write*, and its answer says so in the form that `push-token.ts` expects.
2. `/user/installations` and its lists of repositories show the narrowed token only that repository. If they show everything the person can reach, every push is refused.
3. The narrowed token cannot read or change another repository of the person, or open a pull request.
4. Git can push with it, with `--atomic` and leases, also to a branch that does not exist yet.
5. Cancelling it ends it, and leaves the person's own sign-in and its renewal working. How long it lasts if it is not cancelled.
6. With and without `workflows`, also for a push that brings in workflow changes which are already on the main branch.
7. `forks_count` includes forks that the person cannot see. This takes a second account, which makes a private fork of a private repository that both can read. Read with the first account, which must get 404 for the fork itself, the count has to go from 0 to 1. Also how long that takes. If the fork is not counted, [the refusal of repositories with forks](#pull-requests-in-other-repositories) does not hold, and the host must not be added.

## Left to connect, once step 6 is in

1. **Gateway:** send `POST /bundles` to `DropBox.receive`; call `DropBox.claim` before printing a request, and answer 400 if it gives null; call `release` with the answer. It needs a volume at a folder that only the gateway can write to.
2. **Docker backend:** `publish` starts the check (`/clean` and `/drop` read only, `/checked` writable, no network, a user of its own) and then the push (`/clean` and `/checked` read only). A check without a result counts as refused, because nothing was sent. The check needs up to 1.6 GB in `/tmp` and the push 600 MB, as a limit that Docker enforces, together with limits on memory and processes. **Both containers also have to be ended from outside** a little after their own 5 minutes: the program does not limit what it does between two calls of git, and a part of git can outlive the one that was ended. An ended check is a refusal, an ended push is unknown. Two new volumes per run have to be made and removed.
3. **Images:** step 6's git image copies `src/git`, so it has both programs. In `programs.ts`, `push` is still a stand-in and `check` is missing.
4. **Tools server:** a *publish* tool that runs `git bundle create` for the branches without what `/clean` has, sends the file, and then the request with its ID as `bundle`.
5. **The agent's committer:** the working copy has to use `committerEmail(...)` instead of the placeholder of step 6, or every commit is refused. It belongs in the input of the work stage.
6. **`actForRun`** in `connections/actor.ts`: an `ActorClient` for the starter's connection while the run goes on. The tests use `actAs`, which needs a browser session.
7. **An unclear push:** `hasUnclearPush` has to be true from `started` until `pushed` or a `refused` with `endsPush`, also after a restart. A person needs a way to settle it: either the branches are not the run's, or they confirm that they are. A confirmed branch should count as changed by others, so that it is only added to. Until that exists, such a run cannot publish again.
8. **Run state:** `PublishSteps` in `publishing.ts` is the whole list: reading `RunFacts` from the tables, saving pushes, branches and pull request numbers, and one lock per run for publishing and opening. The tables of step 2 have the columns, except that a sync has to be able to move `pushed_sha` for a branch that others changed, and that `pullAttempt` needs a column of its own. `pullStarting` has to commit it before it returns. After a restart, asking the runner to `publish` again gives the first result.
9. **The worker** takes `requests` of the runner, calls `publish`, sends the `answer`, and shows `warnings` to the starter. It also publishes once more at the end, as section 7 of the design asks.
10. **GitHub App:** the `workflows` permission, for workspaces that let agents change workflow files. Until the app has it, their pushes are refused.

## Not verified

- **Anything on the real GitHub.** Pushes went to real git behind a local web server, and the API was a stand-in made from GitHub's documentation. Publishing stays off until [the trial](#the-provider-trial).
- **That a token is always cancelled.** Sprout asks once. If that fails, or Sprout is ended before, the token works until GitHub ends it.
- Whether `forks_count` includes forks that the starter cannot see. [The trial](#the-provider-trial) has to show it.
- Large repositories, and pushes near the size limit.
- The limit on the size of one file on Windows, where only the tests run. There it does not exist.