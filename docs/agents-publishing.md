# Publishing an agent's work: how the parts fit together

This is step 7 in [the design](agents-design.md#12-delivery): how what an agent committed becomes a draft pull request. **It is switched off:** without [the provider trial](#the-provider-trial) Sprout makes no token and sends nothing, and agents are not offered to publish. The rules themselves are in [section 6 of the design](agents-design.md#6-git-access).

## The parts

| Part | Where | Does |
| --- | --- | --- |
| Tool | `apps/runner/src/tools/server.ts` | *publish*, for the agent. Packs the commits of its local branches and sends them with the request. Not trusted |
| Drop box | `apps/runner/src/gateway/drop-box.ts` | Keeps the agent's commits as a file until they are checked |
| Containers | `apps/runner/src/docker/docker.ts` | `publish` runs the check and then the push, each in a container of its own, and ends those that hang |
| Check | `apps/runner/src/git/check-commits.ts`, started by `check.ts` | Applies the rules to every new commit. No token, no network. Hands over a new pack and a list of commits |
| Push | `apps/runner/src/git/push-commits.ts`, started by `push.ts` | Pushes from a fresh repository, all or nothing |
| Git settings | `apps/runner/src/git/git.ts` | The only settings git gets in both |
| Decision and pull requests | `apps/api/src/agents/publishing.ts` | What may be pushed, freezing, opening and updating drafts. `publish` runs all steps in order |
| Run | `apps/api/src/agents/run-publishing.ts` | Takes the agent's requests, keeps the records, finds out what became of a push after a restart, and lets a person settle an unclear one |
| Acting | `actForRun` in `apps/api/src/connections/actor.ts` | The starter's account without their browser, while the run goes on. Its actor changes nothing but by opening drafts and editing a title, description or target, and reads only what publishing asks about the repository. It decides that from the request itself. The code it runs is trusted all the same: it also gets the starter's connection, to make the token for the push |
| Token | `apps/api/src/agents/push-token.ts` | Makes a token for one repository, checks what GitHub made, and asks GitHub to cancel it afterwards |
| Switch | `apps/api/src/agents/provider-trial.ts` | The code hosts where publishing has been tried. Empty |
| GitHub | `apps/api/src/connections/providers/github-publishing.ts` | The few requests this needs. Merging, approving and marking ready are not among them |

## From a request to an answer

1. The agent commits to a local branch and calls *publish*. When Claude Code ends, the command server does the same for whatever is committed and not published yet, before the run is over.
2. The worker of the API, which looks at each run every few seconds, asks the runner for the oldest request. It handles one at a time.
3. It decides, makes the token, and saves a row for each branch in `agent_run_pushes` as `started`. That happens under a lock on the run, so a stop is either seen here or comes after it. Right before it sends the push to the runner it looks once more whether the run was stopped or taken over by another instance. A stop that is saved after that look is up to the runner, which refuses from the moment it hears of it. If the push gets there first it goes on, and the starter is told.
4. The runner checks and pushes. Each request is pushed at most once, whoever asks and however often.
5. The API saves the result and the branches, opens or updates the drafts, and answers the agent last.

**If the API ends anywhere in between**, the next instance that looks at the run finds the `started` rows and asks the runner what became of that push (`published`), which waits for one that is under way and begins nothing. If none was ever begun, the request is decided on anew. If all is saved and only the answer is missing, the drafts are looked at again and the answer is given again. This also happens after a stop, because what a push has moved stays moved: the starter then gets a warning on the run.

**If the runner ends**, a check or push that is under way goes on, and its limit still holds afterwards. A check only counts for the rules it went by. One that was allowed under other rules is made again.

## Settling an unclear push

If nobody knows how a push ended and a branch has moved, or cannot be read, the run can publish nothing more. `GET /agents/runs/:id` then has `hasUnclearPush`. The starter or a workspace owner looks at the branches (`GET /agents/runs/:id/unclear-push`), which Sprout reads with that person's own account, and says about exactly what they were shown (`POST`, the same address) whether they are from the run:

- **They are.** The run goes on from where the branches are now. They count as changed by others, so it can add to them and never rewrite them.
- **They are not.** New branches stay someone else's, and the agent has to choose other names. A branch the run had before stays recorded where it was, and has to be synced if it has moved.

If a branch has moved since it was shown, nothing is saved and they have to look again. It takes someone who can change the repository. Who settled it and when is kept with the push. The page for this comes with step 8.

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
| The container that checks | 5.5 minutes, 1.6 GB in `/tmp`, 1 GB of memory besides, 512 processes | Docker and the runner. If it is ended, that is a refusal |
| The container that pushes | 5.5 minutes, 600 MB in `/tmp`, 1 GB of memory besides, 512 processes | Docker and the runner. If it is ended, the outcome is unknown |
| Pushing | 5 minutes in all, with the code host's answers | Push |
| One file that git writes | 200 MB | Check and push, with `ulimit` |
| Working space of a check | 1 GB, looked at between steps. One step can go over it by its files of up to 200 MB | Check |
| Packs kept for a run | 200, and 500 MB together | Check. The run can then publish nothing more |

Docker keeps `/tmp` in memory. So while it checks, **a host needs up to 2.6 GB more** than the two containers of the run use, and while it pushes 1.6 GB. That much is used only for the largest commits. The two never run at the same time for one run. The volumes for the drop box and for checked packs have no limit from Docker, only those in the table.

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

## Left to later steps

1. **The provider trial**, and then adding the host to the list.
2. **Kubernetes:** its backend needs the check, the two volumes, `published`, and the same limits. The tests in `contract.ts` cover the calls.
3. **Screens** for warnings, pushes and an unclear push (step 8).
4. ***sync*** (step 12). Until then, a branch that someone else has moved stays refused for the rest of the run, also after a person has confirmed a branch that is at another commit than the one that was pushed.
5. **GitHub App:** the `workflows` permission, for workspaces that let agents change workflow files. Until the app has it, their pushes are refused.
6. **The link to Sprout's own copy of a pull request:** a run saves the number, and not yet `pull_request_id`.

## Not verified

- **Anything on the real GitHub.** Pushes went to real git behind a local web server, and the API was a stand-in made from GitHub's documentation. Publishing stays off until [the trial](#the-provider-trial).
- **That a token is always cancelled.** Sprout asks once. If that fails, or Sprout is ended before, the token works until GitHub ends it.
- Whether `forks_count` includes forks that the starter cannot see. [The trial](#the-provider-trial) has to show it.
- Large repositories, and pushes near the size limit.
- **How well Claude uses the tool**, and how good the titles are that the command server makes for what the agent left unpublished. It takes them from the last commit.
- A push that ends the whole time of a run: if the run is over before its drafts were opened, the branch is there without one.
- The limit on the size of one file on Windows, where only the tests run. There it does not exist.