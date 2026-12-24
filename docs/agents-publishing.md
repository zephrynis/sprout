# Publishing an agent's work: how the parts fit together

The core of step 7 in [the design](agents-design.md#12-delivery): the drop box, the checks on commits, the push and the draft pull requests. **Nothing calls it yet.** It was built beside step 6, and the last section lists what is left to connect. The rules themselves are in [section 6 of the design](agents-design.md#6-git-access).

## The parts

| Part | Where | Does |
| --- | --- | --- |
| Drop box | `apps/runner/src/gateway/drop-box.ts` | Keeps the agent's commits as a file until they are checked |
| Check | `apps/runner/src/git/check-commits.ts`, started by `check.ts` | Applies the rules to every new commit. No token, no network. Hands over a new pack and a list of commits |
| Push | `apps/runner/src/git/push-commits.ts`, started by `push.ts` | Pushes from a fresh repository, all or nothing |
| Git settings | `apps/runner/src/git/git.ts` | The only settings git gets in both |
| Decision and pull requests | `apps/api/src/agents/publishing.ts` | What may be pushed, freezing, opening and updating drafts. `publish` runs all steps in order |
| Token | `apps/api/src/agents/push-token.ts` | Makes a token for one repository, checks what GitHub made, and cancels it afterwards |
| GitHub | `apps/api/src/connections/providers/github-publishing.ts` | The few requests this needs. Merging, approving and marking ready are not among them |

## Which part refuses what

| Refused | By |
| --- | --- |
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
| Another committer, or more than 100 MB | Check. The drop box also stops at that size |

## What building it showed

- **A refusal from git is not proof that nothing was pushed.** When a connection that git uses again breaks off, curl sends the whole push a second time without saying so. The host refuses the second one, although the first has moved the branches. So no connection is used twice, and after a refusal the push looks at the branches once more.
- **Git calls a branch up to date if it is already at the new commit, whatever the lease says.** A branch that someone else has just made there would pass for the run's own. The push therefore looks before it pushes, and does not claim a branch that turns up in between.
- **A commit can claim a text encoding that turns another committer's address into the allowed one** in what git prints. The check reads the bytes of the commit.
- **An ID of only zeros means "nothing" to git**, and pushing nothing deletes a branch. The runner's input no longer accepts it.
- **The clean copy never gets what was pushed.** Later checks know those commits from the packs of earlier ones, which therefore have to stay until the run is removed.
- **What belongs to an upper layer is decided from Sprout's own records.** The API sends them along in `above`, also for branches that do not move now.

## Left to connect, once step 6 is in

1. **Gateway:** send `POST /bundles` to `DropBox.receive`; call `DropBox.claim` before printing a request, and answer 400 if it gives null; call `release` with the answer. It needs a volume at a folder that only the gateway can write to.
2. **Docker backend:** `publish` starts the check (`/clean` and `/drop` read only, `/checked` writable, no network, a user of its own) and then the push (`/clean` and `/checked` read only). A check without a result counts as refused, because nothing was sent. Both need room in `/tmp` for about twice the size limit. Two new volumes per run have to be made and removed.
3. **Images:** step 6's git image copies `src/git`, so it has both programs. In `programs.ts`, `push` is still a stand-in and `check` is missing.
4. **Tools server:** a *publish* tool that runs `git bundle create` for the branches without what `/clean` has, sends the file, and then the request with its ID as `bundle`.
5. **The agent's committer:** the working copy has to use `committerEmail(...)` instead of the placeholder of step 6, or every commit is refused. It belongs in the input of the work stage.
6. **`actForRun`** in `connections/actor.ts`: an `ActorClient` for the starter's connection while the run goes on. The tests use `actAs`, which needs a browser session.
7. **Run state:** `PublishSteps` in `publishing.ts` is the whole list: reading `RunFacts` from the tables, saving pushes, branches and pull request numbers, and one lock per run for publishing and opening. The tables of step 2 have the columns, except that a sync has to be able to move `pushed_sha` for a branch that others changed. After a restart, asking the runner to `publish` again gives the first result.
8. **The worker** takes `requests` of the runner, calls `publish`, sends the `answer`, and shows `warnings` to the starter. It also publishes once more at the end, as section 7 of the design asks.
9. **GitHub App:** the `workflows` permission, for workspaces that let agents change workflow files. Until the app has it, their pushes are refused.

## Not verified

- **Anything on the real GitHub.** Pushes went to real git behind a local web server, and the API was a stand-in made from GitHub's documentation. That includes whether GitHub accepts a narrowed token for a push, and whether cancelling it leaves the person signed in.
- **Whether GitHub's lists of repositories respect a narrowed token.** GitHub's answer does not name the repositories, so Sprout asks with the new token what it can see. If GitHub lists everything the person can reach, every push is refused. The trial in step 0 has to show this first.
- Whether a push that brings in workflow changes which are already on the main branch needs the `workflows` permission.
- Pull requests from the agent's branch into another repository, such as the parent of a fork. They are not looked for.
- Large repositories, and pushes near the size limit.
- New submodules and Git LFS files in the agent's commits. Fetching refuses repositories that have them, but the check does not look for them.