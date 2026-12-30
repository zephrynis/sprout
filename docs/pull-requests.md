# Pull requests

Sprout shows the pull requests of the repositories a workspace chooses, and lets people review and merge them without leaving. It works with GitHub, GitLab (where they are merge requests) and Forgejo.

Two kinds of access are kept apart:

- **The workspace's connection reads**, in the background, and never does anything else.
- **Every action uses the account of the person who pressed the button.** Without a connected account of your own you can read, but not act. Sprout never falls back to anyone else's.

## Setting it up

1. An administrator adds the service, and an owner connects the workspace to it: see [Integrations](integrations.md).
2. An owner opens **Workspace settings → Integrations**, chooses **Pull requests** beside the connection, and ticks repositories. Nothing is shown until then. **Every member, but no [guest](team-access.md), can then read their pull requests, comments and code, including private ones.**
3. Everyone who wants to act connects their own account under **Account settings → Connected accounts**, with **Read and act**. **Only say who I am** is enough for the *To review* and *Created* lists and for notifications.

The first time, Sprout reads open pull requests and those finished in the last 90 days, at most 500 per repository.

## What you can do

Comment, review with comments on lines, approve, ask for changes, reply, resolve threads, ask for reviewers, merge, merge when ready, update the branch, close, reopen, turn into a draft and back, edit the title and description, change labels, run failed checks again, and open a pull request between two branches of a repository.

- **The host decides.** Sprout shows what your account may do, and the host checks again. Branch protection is never bypassed, even for those who could.
- **Only as the account you were shown.** If you have switched to another of your accounts since, in another tab for example, nothing is sent until you have seen which one it is now.
- **Only what you have seen.** Reviews and merges are about the commit on your screen. If someone has pushed since, nothing is sent until you have looked.
- **The whole stack.** On GitHub, merging a pull request that is part of a [stack](https://docs.github.com/en/pull-requests/reference/stacked-pull-requests) also merges every open one below it, and so does merging when ready. Sprout lists them all with their commits before you agree, and reads them again just before sending. If one was added, removed or pushed to, nothing is sent. This is not an exact snapshot: GitHub only checks the commit of the pull request you merge, so a push to one below it between that last check and the merge is merged too. If that matters, merge one at a time, starting from the bottom. If Sprout cannot tell what belongs to the stack, it does not merge. When GitHub's list of stacks cannot be read, only pull requests that could have others below them have to wait. Commit messages are left to GitHub.
- **Once.** Pressing twice acts once. If the host does not answer, Sprout says that the outcome is uncertain and shows what is there now, or says that it could not read that either. A pull request that turns out to be merged is not counted as your doing unless the host confirms it. It never tries again by itself.
- Merging can move [the issues it closes](#closing-issues) to Done.

What was done from Sprout is kept for 90 days, without the text: yours under **Connected accounts**, and everyone's for owners under the workspace's **Integrations**.

### Differences between hosts

| | GitHub | GitLab | Forgejo |
| --- | --- | --- | --- |
| Actions | On | **Off until an administrator turns them on.** They have not been tested with a real server | On |
| Reply in threads and resolve them | Yes | Yes | Opens Forgejo, which offers no way to do it from outside |
| Run failed checks again | GitHub Actions | The latest pipeline | From version 17 |
| Bring the branch up to date | Merges the target in | **Rebases**, which rewrites the branch | Merges the target in |
| Comment on several lines at once | Yes | One line | From version 17 |
| Asking for changes | Yes | GitLab may record it as only "reviewed" | Yes |

Administrators can turn actions off for a service in **Admin settings → Integrations → Edit**.

## Issues

A pull request is linked to an issue when its title or branch names the issue's key (`ENG-142`, in any case), or its description does in capitals and outside code. You can also link and unlink by hand, on either page. A link you remove stays removed.

### Closing issues

A pull request whose description says that it closes an issue moves that issue to Done when it is merged. If your workspace has several statuses in that group, it gets the first. This is off until someone turns it on for the issue's team, under **Pull requests** in the team's settings.

- Write `Closes ENG-142`, or several as in `Fixes ENG-1, ENG-2 and ENG-3`. `close`, `closes`, `closed`, `fix`, `fixes`, `fixed`, `resolve`, `resolves` and `resolved` all work. Issues that are only mentioned, or that you unlinked, stay as they are.
- Only pull requests that go into the repository's default branch count, directly or as part of a stack.
- If other open pull requests close the same issue, it moves when the last of them is merged. If that one is closed or unlinked instead, move the issue yourself.
- The issue's activity names whoever merged it, if they have connected their account, and the pull request.

## Reading changes

Files are grouped into implementation, tests, documentation, configuration and generated, by their paths. Line counts leave out everything but implementation; hover to see them all. Generated and very large files start folded.

*Reviewed* marks are your own, and end when the file's changes do. A review you have not sent stays in your browser until you send it.

The **Guide** page has a model lead through the changes, if an owner has connected one: see [Guides](guides.md).

Keys: `]` and `[` next and previous file, `t` go to file, `s` unified or split, `e` reviewed.

## Notifications

You are told when your review is asked for; when someone reviews, comments on, merges or closes yours, or its checks fail; about answers in threads you have written in; and when a pull request linked to your issue is opened, merged or closed. Never about what you did yourself. Sprout recognises you by your connected accounts. **Account settings → Notifications** has a switch each for comments, failed checks and everything else.

## How changes arrive

Sprout looks at each repository every 2 minutes, or every 10 when a connection has more than 20 without events. When the host reports changes itself, they show within seconds, and Sprout only looks every 30 minutes to catch up on anything lost.

| Host | How to have it report changes |
| --- | --- |
| GitHub | Through the GitHub App, if it has a webhook. Nothing to do per repository |
| GitLab | **Report changes** beside the repository: add a webhook in GitLab with the address shown, and paste its signing token (GitLab 19 or newer) |
| Forgejo | **Report changes** beside the repository: make a secret, and paste it into a webhook in Forgejo |

Forgejo sends nothing when an outside system reports a commit status, so those take until the next look.

## Changing an existing GitHub App

An app created by an older version of Sprout can only read, and is not told about pull requests. Reading works as before. To let people act:

1. **The app's owner**, on GitHub: open the app's settings, then **Permissions & events**. Under *Repository permissions* set
   - **Actions**, **Contents** and **Pull requests**: *Read and write*
   - **Checks**, **Commit statuses**, **Issues** and **Metadata**: *Read-only*
2. If the app has a webhook, tick these events on the same page: *Check run*, *Issue comment*, *Pull request*, *Pull request review*, *Pull request review comment*, *Pull request review thread*, *Status*. Save.
3. **The owner of each account it is installed on** approves the request that GitHub sends, or does so under **Settings → Applications → Configure**.

**Admin settings → Integrations** lists what is missing, and has a **Check again** button. Do not create the app again unless it has no webhook and you want one: everyone would have to reconnect.

*Contents: read and write* would also allow pushing code. Sprout only uses it with a person's own sign-in, which can never do more than that person, and only to merge, to update branches and to push [what an agent did](agents-publishing.md) to a branch of its own. The tokens it uses in the background are limited to reading, whatever the app may do.

The app does not ask to change workflow files. If GitHub refuses to merge a pull request that touches `.github/workflows`, merge that one on GitHub.

## Security

- [Agents can review](agents-reviews.md) in the name of whoever asks them to. They only comment.
- Actions need a browser session. API tokens and AI assistants connected through [MCP](mcp.md) can read pull requests, but never comment, review or merge. An assistant can have [one of Sprout's agents](mcp.md#starting-agents) review one or go on with it, if you allowed that and agree each time.
- What people write at a host is shown without HTML, and pictures become links. The bundled web server sends a Content Security Policy that only lets Sprout's own code run; if you serve the web app yourself, copy the header from [`apps/web/Caddyfile`](../apps/web/Caddyfile).
- Descriptions, comments and code are fetched when someone opens a pull request, and not stored. A [guide](guides.md), which describes the code, is. The API keeps them in memory for up to a minute, so that several people reading one do not each cost a request.
- If the host refuses to show the conversation or the changes, that part says so and is only asked for again when someone presses "Try again". What the page had read of the pull request before is thrown away. The other parts go on working if the host allows them.
