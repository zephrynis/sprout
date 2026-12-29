# Publishing an agent's work: how the parts fit together

This is step 7 in [the design](agents-design.md#12-delivery): how what an agent committed becomes a draft pull request. **It works on github.com, and only for public repositories.** Nobody has tried it with the real GitHub: the owner decided to [go without that trial](#the-provider-trial). For any other code host Sprout makes no token and sends nothing, and agents are not offered to publish. What the GitHub App needs is [below](#what-it-needs-at-github). The rules themselves are in [section 6 of the design](agents-design.md#6-git-access).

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
| Token | `apps/api/src/agents/push-token.ts` | Asks GitHub for a token for one repository, checks its permissions, and asks GitHub to cancel it afterwards |
| Switch | `apps/api/src/agents/provider-trial.ts` | The code hosts where agents may publish: `https://github.com` |
| Before the start | `apps/api/src/agents/publish-preview.ts` | Tells the starter why a run could not publish. Allows nothing |
| Going on | `apps/api/src/agents/follow-ups.ts` | Starts a run that takes over the branches of an earlier one. What it is told is put together in `feedback.ts` |
| GitHub | `apps/api/src/connections/providers/github-publishing.ts` | The few requests this needs. Merging, approving and marking ready are not among them |

## From a request to an answer

1. The agent commits to a local branch and calls *publish*. When Claude Code ends, the command server does the same for whatever is committed and not published yet, before the run is over.
2. The worker of the API, which looks at each run every few seconds, asks the runner for the oldest request. It handles one at a time.
3. It decides, makes the token, and saves a row for each branch in `agent_run_pushes` as `started`. That happens under a lock on the run, so a stop is either seen here or comes after it. Right before it sends the push to the runner it looks once more whether the run was stopped or taken over by another instance. A stop that is saved after that look is up to the runner, which refuses from the moment it hears of it. If the push gets there first it goes on, and the starter is told.
4. The runner checks and pushes. Each request is pushed at most once, whoever asks and however often.
5. The API saves the result and the branches, opens or updates the drafts, and answers the agent last, with their addresses.

**If the API ends anywhere in between**, the next instance that looks at the run finds the `started` rows and asks the runner what became of that push (`published`), which waits for one that is under way and begins nothing. If none was ever begun, the request is decided on anew. If all is saved and only the answer is missing, the drafts are looked at again and the answer is given again. This also happens after a stop, because what a push has moved stays moved: the starter then gets a warning on the run.

**If the runner ends**, a check or push that is under way goes on, and its limit still holds afterwards. A check only counts for the rules it went by. One that was allowed under other rules is made again.

## Settling an unclear push

If nobody knows how a push ended and a branch has moved, or cannot be read, the run can publish nothing more. `GET /agents/runs/:id` then has `hasUnclearPush`. The starter or a workspace owner looks at the branches (`GET /agents/runs/:id/unclear-push`), which Sprout reads with that person's own account, and says about exactly what they were shown (`POST`, the same address) whether they are from the run:

- **They are.** The run goes on from where the branches are now. They count as changed by others, so it can add to them and never rewrite them.
- **They are not.** New branches stay someone else's, and the agent has to choose other names. A branch the run had before stays recorded where it was, and has to be synced if it has moved.

If a branch has moved since it was shown, nothing is saved and they have to look again. It takes someone who can change the repository. Who settled it and when is kept with the push. The page of the run has a box for this.

## Going on with a pull request

A [follow-up run](agents-design.md#what-step-13-settled) has the prefix, the starting commit and the branches of the run before, marked as `taken_over`. Their commits are written down when they are fetched, whoever made them. From then on the same rules hold as for every run, and three more: it can publish only to the branch of its pull request, only while that is open, and it never rewrites a branch it took over. It changes nothing about the pull request itself. Nor does it push to a branch that is protected, also where GitHub would let the starter past the rules. Unlike a first run, it can add to its branch [where the repository has forks](#pull-requests-in-other-repositories).

## Which part refuses what

| Refused | By |
| --- | --- |
| Everything, at a code host that is not on the list | Decision and token |
| A repository that is not public, or where GitHub does not clearly say so | Decision, before a token is made and again right before the push, and again before a pull request is opened or edited |
| A repository that the run has not opened | Decision: the address of the push comes from Sprout's own record and GitHub's answer about that repository, never from the agent. The push goes to that address only |
| Everything, in all its repositories, while it is not known how an earlier push ended | Decision |
| A fork, missing fork metadata, or an existing branch on an original with forks, unless it is the one a follow-up goes on with | Decision, also when no commit is new, and again before a pull request is opened or edited |
| A run that ended, a starter who lost access, a repository that is excluded, not opened or read only | Decision |
| A public repository, once the run has opened a private one and no owner has allowed that | Decision, before the push and again before a pull request is opened or edited |
| A branch outside the prefix | Decision, input check of the runner, check and push |
| The branch that is the default one now, also if a person made one of the run's branches that, or where GitHub does not say which it is | Decision, right before the push is allowed, then push: a look at `HEAD` before anything is sent |
| A protected branch, for a follow-up, or where GitHub does not say whether it is | Before the start, and decision, right before the push is allowed |
| A tag, or deleting a branch | Input check of the runner, check and push. Only full `refs/heads/` names and commits are ever pushed |
| A branch that exists already, or moved | Decision, then push: a look at the branches and a lease on each |
| Rewriting a branch that others changed, or that an earlier run made | Check and push |
| Another branch than that of the pull request a run goes on with, or one whose pull request was merged or closed | Decision |
| A frozen pull request | Decision, and again before a pull request is edited |
| Commits of an upper layer in the branch below | Check |
| History from before the starting commit | Check |
| Workflow changes, in any commit | Check |
| Private to public | Decision, and again before every write to a pull request |
| Another committer **email**. The committer's name, and everything about the author, is free text and proves nothing | Check |
| Submodules and Git LFS, in any commit, by the same rule as when fetching | Check |
| Too much of anything | See [Limits](#limits) |

## The token may reach more than one repository

Sprout asks GitHub for a token for one repository alone, the one that is pushed to. **It does not rely on getting one.** On a real install, GitHub listed 103 repositories for such a token. Whether it could really write to them is not known. Until 24 December 2026 Sprout refused every push for that reason. The owner then decided that this listing must not stop a push, because Sprout itself is what keeps an agent to its repository:

- **The agent and the repository's code never get the token.** Only the trusted push step does, in a container of its own that runs nothing from the repository and reaches only the code host.
- **That step goes to one address**, which Sprout works out itself. The agent cannot name one, git reads no settings from the repository, the clean copy or the environment, and follows no redirects.
- **It pushes only checked commits**, to the run's own branches, and never to the default one.

Sprout no longer asks for the list. If GitHub says that the token is for all repositories of the installation, the log of the API has a warning. Other permissions than asked for are still a refusal.

**What remains:** during a push there may be a token, inside the trusted push step, that can write to every repository that both the starter and the GitHub App can change, private ones included. It also passes through the API and the runner. A bug in git or in that step, or a break-in to the API, the runner or their host, could then reach all of those, and not only the run's repository. The token has *Contents: write*, which is also enough to merge pull requests. Sprout asks GitHub to cancel it right after the push. If that fails, it works until GitHub ends it. To make this smaller, install the GitHub App only on the repositories that need it.

## What it needs at GitHub

The app that Sprout creates has all of this. An app from an older version may not: see [Changing an existing GitHub App](pull-requests.md#changing-an-existing-github-app).

- **Repository permissions of the app:** *Contents* and *Pull requests: read and write*, *Metadata: read-only*. The owner of each account it is installed on has to have approved them.
- **The app is installed** on the account that has the repository, with the repository among the chosen ones, and the workspace shows it through that installation.
- **The starter has signed in to GitHub through the app**, to act and not only to say who they are. An access token will not do. They need write access to the repository.
- **The repository** is public, not archived and not a fork. If it has forks, all requested branches must be new, except in a follow-up.
- *Workflows: read and write* only where a workspace [lets agents change workflow files](agents-design.md). With that switch on and without the permission, GitHub makes no token and every push is refused.

## When something is refused

The dialog that starts a run says beforehand if its repository, account or app is in the way. With several repositories it says where the run can push. After that:

| Where | What |
| --- | --- |
| The activity on the page of the run | Each push that was refused, with the reason |
| The top of that page | Why commits that were pushed got no pull request. For the starter only |
| The log of the API | `Run <id> could not publish: <reason>` |

**A refused push can be tried again only while the run goes on:** the agent can publish again, and what is still unpublished when it ends is tried once more. After that there is no way to publish it. The files of a run that ended normally or was stopped are deleted at once, with its commits, even if every push was refused. Those of a run that failed or ran out of time stay for 24 hours, but Sprout has no way to publish from them. *Start again* is a new run, which starts from the beginning. *Send agent back* goes on from what is on the pull request.

Reasons name the status that GitHub answered with. A push begins with a dry run, which sends nothing. So if the token cannot write, that is a refusal with a reason, and not a push of which nobody knows how it ended.

## Who made a branch

A run owns a branch only if it made it. So **Sprout calls a push done only when git got the code host's answer to that very push.** If the answer is lost, it looks at the branches:

- **None has moved:** the run may try again. If the first push still arrives later, the branch is not where Sprout recorded it, and counts as someone else's.
- **Anything else, even if every branch is at the right commit:** the outcome stays unknown. Someone else can have pushed the same commit first, or deleted the branch and made it again. No branch is recorded, no pull request is opened, and `hasUnclearPush` refuses every later request of the run until a person has looked.

The price is that a lost answer stops a run although the push most likely arrived.

## Pull requests in other repositories

GitHub does not reliably list pull requests from a branch into other repositories in the same fork network. **Agents cannot publish to a fork, or when GitHub omits the fork flag or count.** On a public original with forks, a first run uses a fresh name under its prefix for every branch in each publish. A new stack is fine. Even a branch this run just pushed cannot be included again, not even unchanged. This also rules out edits to existing drafts.

**A follow-up is the exception.** It adds commits to the branch of the one pull request that a person chose, if that branch is in the original itself. The owner of Sprout decided this, because otherwise nobody could send an agent back in a repository that has ever been forked. **Sprout still cannot see whether a pull request into a fork uses the same branch.** If there is one, it gets the commits too, even if it is ready for review or set to merge by itself. The dialog says so each time, also where there are no forks yet. Everything Sprout can see is checked as before: every pull request in the repository itself, whether it is a draft, and whether the branch was moved. The push only adds, with a lease on where the branch was.

After a successful publish reports this restriction, the runner sends later unpublished tips separately at the end of the run, using fresh names instead of updating published branches. These drafts target the starting branch, so their diffs may include earlier work. Resuming an interrupted publish can recognise unchanged drafts and open missing ones without pushing again.

For a first run where there are forks, Sprout checks that each branch is unrecorded and absent, still checks local pull requests, and requires an empty Git lease for each creation. That way the push cannot move the head of an existing cross-repository pull request. Sprout can open local drafts for the newly created branches. With zero forks, the usual update rules apply. The fork count is checked again before handing off the push, not locked: a first fork created afterwards may only be noticed after the push, when Sprout warns about updates it cannot check.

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

**It was skipped.** The plan was to try all of this with a throwaway account and repository before anything is published on github.com. On 24 December 2026 the owner of Sprout decided to switch publishing on without that, for public repositories only. `provenHosts` in `provider-trial.ts` therefore has `https://github.com`. There is no setting for it, and another host still needs the trial, or a decision like this one.

What rests on [GitHub's documentation](https://docs.github.com/en/rest) alone, as read on that day, and what happens if it is not so:

| What GitHub says | If it is not so |
| --- | --- |
| [`POST /applications/{client_id}/token/scoped`](https://docs.github.com/en/rest/apps/apps#create-a-scoped-access-token) narrows a person's token to `repository_ids` and `permissions`, and answers 200 with `token` and `installation`, which has `permissions` and `repository_selection` | Refused, unless the answer has exactly the permissions that were asked for. If it does not say `selected`, the log has a warning |
| The narrowed token can do nothing in other repositories, and cannot open pull requests | **Nothing notices**, and [Sprout does not rely on it](#the-token-may-reach-more-than-one-repository). Drafts are opened with the starter's own sign-in, not with this token |
| Git takes the token as a password for the user `x-access-token`, if the app has *Contents* | Refused, with the status, by the look at the branches or the dry run |
| Git's `--atomic` and leases | Refused without `--atomic`. Leases are checked by git here, and by GitHub as it takes the push |
| [`DELETE /applications/{client_id}/token`](https://docs.github.com/en/rest/apps/oauth-applications#delete-an-app-token) ends that one token. The person's own sign-in is ended by another address, `/grant` | If it ended more, the person would have to connect GitHub again after a push. If it fails, the log says so and the token works until GitHub ends it. User tokens last 8 hours unless the app turned that off; that this holds for narrowed ones is not documented |
| [`POST /repos/{owner}/{repo}/pulls`](https://docs.github.com/en/rest/pulls/pulls#create-a-pull-request) with `draft`. Public repositories have drafts on every plan | No pull request, and the starter is told. Never an ordinary one instead |
| A push without the *Workflows* permission is taken if it only brings in workflow files that are on the main branch already | GitHub turns the push down, and its reason is shown |
| [All forks of a public repository are public](https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/working-with-forks/about-permissions-and-visibility-of-forks), so `forks_count` has none that the starter cannot see | A frozen pull request in such a fork could be missed, as it can be [in a follow-up](#pull-requests-in-other-repositories) anyway. This is why private repositories, where that is not so, are left out |

These were checked against the real GitHub on that day, by reading only and with an ordinary token: the shape of a repository, a branch and the answer to the question about pull requests, and what git says when a token is not accepted.

**To allow private repositories, make the trial.** It has to show the first three lines, with a second account for the second, that cancelling leaves the person's sign-in and its renewal working, and that `forks_count` goes up when the second account makes a private fork that the first cannot see.

## Left to later steps

1. **Private repositories**, after [the trial](#the-provider-trial).
2. ***sync*** (step 12). Until then, a branch that someone else has moved stays refused for the rest of the run, also after a person has confirmed a branch that is at another commit than the one that was pushed.
3. **GitHub App:** the `workflows` permission, for workspaces that let agents change workflow files. Until the app has it, their pushes are refused.
4. **The link to Sprout's own copy of a pull request:** a run saves the number, and not yet `pull_request_id`.

## Not verified

- **Making a token, pushing with it and opening a draft on the real GitHub.** Pushes went to real git behind a local web server, and the API was a stand-in made from GitHub's documentation. [The table above](#the-provider-trial) says what depends on it.
- **That a token is always cancelled.** Sprout asks once. If that fails, or Sprout is ended before, the token works until GitHub ends it.
- **A repository that is made private during the check or the push.** Whether it is public is a look and not a lock, as with forks. What was pushed by then stays, and no pull request is opened.
- **A branch that is made the default one in the moment between the push's own look and git's push.** Git has no lease on that, so it is not noticed.
- **A branch that is protected in the moment between the decision and the push of a follow-up.** GitHub then decides whether the starter may push all the same.
- Large repositories, and pushes near the size limit.
- **How well Claude uses the tool**, and how good the titles are that the command server makes for what the agent left unpublished. It takes them from the last commit.
- A push that ends the whole time of a run: if the run is over before its drafts were opened, the branch is there without one.
- The limit on the size of one file on Windows, where only the tests run. There it does not exist.
