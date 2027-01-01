# API

All endpoints are under `/api` and speak JSON. Errors look like `{ "error": { "code", "message" } }`. Everything except `/api/auth/*`, `/api/public/*` and `/api/health` needs either the session cookie that sign-in sets, or an API token sent as `Authorization: Bearer <token>`.

AI assistants can use the same data through the [MCP server](mcp.md) at `/api/mcp`.

### Accounts

| Method and path | Purpose |
| --- | --- |
| `POST /auth/sign-up` | Create an account with a new workspace (`workspaceName`) or by joining one (`inviteToken`); signs in |
| `POST /auth/sign-in`, `POST /auth/sign-out` | Start and end a session. An account in no workspace gets `no_workspace`, and signs in by also sending `workspaceName` (while sign-ups are open) or `inviteToken`; both are ignored for other accounts |
| `GET /auth/session` | The signed-in user, current workspace and role |
| `GET /auth/invites/:token` | The workspace an invite link leads to; needs no session |

### Workspaces, members and invites

| Method and path | Purpose |
| --- | --- |
| `GET /workspaces` | Workspaces the user belongs to |
| `POST /workspaces/switch` | Point the session at another of them |
| `GET /members` | People in the current workspace, with their `role`: `owner`, `member` or `guest`. The `email` of others is null for [guests](#private-teams-and-guests) |
| `PATCH /members/:userId` | Make a member a guest, or a guest a member (`role`). Owners only, and not for owners |
| `DELETE /members/:userId` | Remove a member or guest (owners only) |
| `GET /invites`, `POST /invites`, `DELETE /invites/:id` | List, create and revoke invite links (owners only). To invite guests, send the `role` `guest` and the `teamIds` they get, at least one. Without a body, the link is for members |
| `POST /invites/accept` | Join an invite's workspace as the signed-in user |

### Admin settings

For administrators of the installation, from a browser session; see [Admin settings](admin.md).

| Method and path | Purpose |
| --- | --- |
| `GET /auth/config` | What sign-in pages need: whether sign-up and passwords are allowed, and the single sign-on providers. Needs no session |
| `GET /auth/oidc/:slug/start`, `GET /auth/oidc/:slug/callback` | Browser redirects that sign someone in through a provider |
| `GET /admin/settings`, `PATCH /admin/settings` | Read and change `allowSignUp`, `allowPasswordSignIn` and `allowPublicProjects`. Turning the last one off makes every project private again |
| `GET /admin/providers`, `POST /admin/providers`, `PATCH /admin/providers/:id`, `DELETE /admin/providers/:id` | Manage OpenID Connect providers. The client secret is write-only |
| `POST /admin/providers/:id/test` | Check the provider's settings can be read from its issuer |
| `GET /admin/users`, `PATCH /admin/users/:id` | List accounts; grant or remove administrator access |

| `GET /admin/integrations`, `POST /admin/integrations`, `PATCH /admin/integrations/:id`, `DELETE /admin/integrations/:id` | Manage the [services](integrations.md) people can connect to. The client secret is write-only |
| `POST /admin/integrations/:id/test` | Check the address answers like the service, and that a GitHub App's key works |
| `GET /admin/integrations/:id/app-status` | What the GitHub App still needs for [pull requests](pull-requests.md#changing-an-existing-github-app) |
| `POST /admin/integrations/:id/github-app` | The form to post to GitHub to create the app (`public`, and optionally `organization`) |

### Your account

| Method and path | Purpose |
| --- | --- |
| `GET /account/profile` | Your name, email, username, job title and picture address |
| `PATCH /account` | Change your `name`, `username`, `jobTitle` or `email`. Changing the email also needs `currentPassword` |
| `PUT /account/avatar`, `DELETE /account/avatar` | Set your profile picture from a `data:` URL (PNG, JPEG or WebP, up to 256 KB), or remove it |
| `GET /users/:id/avatar` | Someone's profile picture |
| `POST /account/password` | Change your password (`currentPassword`, `newPassword`); ends your other sessions |
| `GET /account/sessions`, `DELETE /account/sessions/:id` | List where you are signed in (browser, address, last activity), and sign one out |
| `GET /account/notifications`, `PATCH /account/notifications` | Which news about pull requests reaches your inbox |
| `PATCH /account/preferences` | Set your `theme` and `importedTheme`, the last one from Open VSX, each in the format of Visual Studio Code. The web app reads them through [sync](sync.md) |
| `POST /account/sign-out-others` | End every session of yours except the current one |
| `GET /account/identities`, `DELETE /account/identities/:id` | The single sign-on providers linked to your account and those you could link; unlink one |
| `POST /account/identities/link` | Start linking a `provider` (its slug). Answers with the address to open |

These need a browser session; an API token cannot change the account.

### Connections

Your own and your workspace's access to [outside services](integrations.md). These need a browser session. A workspace's can be changed by its owners only; members see each one's name and status. Tokens are never returned.

| Method and path | Purpose |
| --- | --- |
| `GET /connections/integrations` | The services that can be connected, and how |
| `GET /connections?owner=personal\|workspace` | List connections |
| `POST /connections` | Connect with a `token` (`integrationId`, `owner`, optional `name`, and for your own `access`: `act` or `identify`). It is tried first |
| `POST /connections/authorize` | Start signing in (`integrationId`, `owner`, and `connectionId` to reconnect). Answers with the address to open |
| `PATCH /connections/:id` | Change the `name` or `access`, or replace the `token` |
| `POST /connections/:id/test` | Check it now |
| `GET /connections/:id/repositories` | The repositories it can reach, and which are `shown` |
| `PUT /connections/:id/repositories` | Show the pull requests of exactly these `repositoryIds` in the workspace (owners only) |
| `DELETE /connections/:id` | Disconnect. `manageUrl` is where to remove access by hand, if the service was not told |
| `GET /connections/setup/:id`, `GET /connections/setup/:id/installations/:installationId`, `POST /connections/setup/:id` | After signing in to connect a workspace through a GitHub App: the accounts, their repositories, and the choice |
| `GET /connect/:integrationId/callback`, `GET /connect/:integrationId/app-created` | Where services send the browser back to |
| `POST /webhooks/:integrationId` | Events from GitHub, checked by signature. Needs no session |

### Connected apps (OAuth)

Apps such as MCP clients sign in through OAuth 2.1 with PKCE; see the [MCP server](mcp.md) guide.

| Method and path | Purpose |
| --- | --- |
| `GET /.well-known/oauth-protected-resource`, `GET /.well-known/oauth-authorization-server` | Discovery documents (not under `/api`) |
| `POST /oauth/register` | An app registers itself and gets a client id |
| `POST /oauth/token`, `POST /oauth/revoke` | Exchange a code or refresh token for tokens; revoke a token. Form-encoded, as OAuth specifies |
| `POST /oauth/authorize/check`, `POST /oauth/authorize` | Used by the approval page: check an app's request, and approve it for a workspace |
| `GET /oauth/grants`, `DELETE /oauth/grants/:id` | List and disconnect the apps you have connected |
| `PATCH /oauth/grants/:id` | Allow an app to [start agents](mcp.md#starting-agents), or no longer (`mayStartRuns`). `POST /oauth/authorize` takes it too, and it is off if left out |

### API tokens

| Method and path | Purpose |
| --- | --- |
| `GET /tokens`, `POST /tokens`, `DELETE /tokens/:id` | List, create (with a `name`) and revoke your own tokens for the current workspace. The token is returned only when created |

A token acts as its owner in the workspace it was created in. Requests made with a token cannot manage tokens or switch workspace; those need a browser session.

### Private teams and guests

A team that `isPrivate` can only be seen by the people in it, and a guest sees only the teams they are in. **Whatever someone cannot see does not seem to exist, for owners too.** Lists and counts leave it out, and asking for it answers `404`, or `400` where it is named in a body. That holds for everything below: issues, projects, notifications, pull requests' links and runs of agents.

Guests can work with the issues of their teams. Anything about repositories, pull requests and agents, and creating or changing teams, projects and labels, answers `403`. See [Private teams and guests](team-access.md) for every rule.

### Teams, statuses, labels and projects

| Method and path | Purpose |
| --- | --- |
| `GET /teams`, `POST /teams`, `POST /teams/:id/join` | List, create and join teams. Creating takes a `name` and a `key`: the team's ID, 2 to 10 letters and digits, unique in the workspace. With `isPrivate`, only the people in it can see it |
| `POST /teams/:id/leave` | Leave a team. Its issues, projects and assignments stay as they are. A team whose last member leaves stays too, and can be joined again. Leaving a team you are not in changes nothing. A private team keeps its last person who is not a guest: 409 `last_member` |
| `PATCH /teams/:id` | Change a team's `name`, `icon`, `color` (a hex colour, such as `#22d3ee`), `isPrivate` (only if you are in it) or `closeOnMerge` (whether merging a pull request moves [the issues it closes](pull-requests.md#closing-issues) to Done). The icon is `terminal`, `palette`, `flame`, `lifebuoy`, `coin`, `settings` or `flag`, one emoji, or a `data:` URL (PNG, JPEG or WebP, up to 40 KB). Its `key` cannot be changed. Showing a private team to the workspace needs a browser session, and `confirmPublic: true` if it has issues in a public project: 409 `confirm_public` |
| `GET /teams/:id/members` | Who is in a team |
| `PUT /teams/:id/members/:userId`, `DELETE /teams/:id/members/:userId` | Add someone from the workspace to a team, or take them out. With your own ID, `DELETE` leaves the team. Issues stay assigned to whoever leaves. The last person of a private team who is not a guest cannot be taken out: 409 `last_member` |
| `GET /statuses`, `POST /statuses` | List the [statuses](#statuses) of the workspace, in order, and add one (`name` and `category`) at the end of its category. Changing them is for owners only |
| `PATCH /statuses/:id` | Rename a status (`name`), or move it to another `category` or `position` (its place in the list of the category, counted from 0; at the end if it is left out). The `position` that the API returns only gives the order, and can have gaps |
| `DELETE /statuses/:id` | Delete a status. Its issues move to the first other one of the category. The last one of a category is refused with 409 |
| `GET /labels`, `POST /labels` | List and create labels |
| `PATCH /labels/:id` | Rename a label (`name`). Owners only |
| `POST /labels/delete` | Delete labels (`ids`), which takes them off their issues. Those that do not exist are skipped. Owners only |
| `GET /projects?teamId=` | List projects with their lead, teams and progress (`issueCount`, `doneCount`). With `teamId`: only projects that belong to that team or have issues in it, counting only its issues |
| `POST /projects` | Create a project: `name`, and optionally `description`, `status`, `leadId`, `targetDate`, `teamIds`. One with no teams is for everyone except guests |
| `GET /projects/:id`, `PATCH /projects/:id` | Read and change one project. `status` is `planned`, `in_progress`, `completed` or `cancelled`. `publicSince` is null unless the project is public |
| `PUT /projects/:id/public` | Make a project public or private (`isPublic`). Owners only, from a browser session, and only while an administrator allows public projects. One whose teams are all private is refused with 409 `private_teams`, and one that is public stops being so once they all are |

### Issues

Wherever the API takes the key of an issue, such as `ENG-142`, it also takes its `id`. Only [public projects](#public-projects) take nothing but keys.

| Method and path | Purpose |
| --- | --- |
| `GET /issues?teamId=&projectId=&parentKey=` | List issues, optionally for one team, one project or the sub-issues of one issue. Each has its `parent` (`id`, `key`, `title` and `status`, or null) and how many sub-issues it has (`subIssueCount`, `subIssueDoneCount`) |
| `POST /issues` | Create an issue. With `parentKey` it becomes a [sub-issue](#sub-issues). It gets the `id` you send, if any, which has to be a new UUID. Sending the same one again, whatever else the request says, changes nothing and answers 200 instead of 201, with the issue as it is now. 409 `id_taken` if anything else has that id |
| `GET /issues/:key`, `PATCH /issues/:key`, `DELETE /issues/:key` | Read, change and delete one issue. Reading includes its linked pull requests and its `subIssues` (`id`, `key`, `title`, `status`, `statusName`, `priority` and `assignee`), and its [relations](#relations). With `descriptionBefore`, a new `description` is refused with 409 `description_changed` if the issue has another one than that by now. Changing `parentKey` moves it under another issue, or under none with null. Moving an issue into a public project needs a browser session and `confirmPublic: true`. If the issue is in a project or under a parent that you cannot see, which then reads as null, changing `projectId` or `parentKey` answers 400. An entry of its `activity` that has an `agentRunId`, also a reply, was made by an agent for the `actor`, in that run |
| `PUT /issues/:key/relations/:other`, `DELETE /issues/:key/relations/:other` | Say what another issue is to this one, with `type`: `blocked_by`, `blocking` or `related`, or remove the [relation](#relations). Both answer with the issue |
| `POST /issues/:key/comments` | Add a comment, or a reply with `parentId`. `attachmentIds` names up to 20 files that were uploaded for it; `body` can then be empty |
| `POST /issues/:key/attachments` | Start uploading a file for a comment on this issue, or to [show within a text](#pictures-and-videos): `name` and `size` in bytes, at most 25 MB. Answers with its `id` and an `uploadUrl`. `:key` can also be a new UUID that an issue is about to be created with |
| `PUT <uploadUrl>` | Send the file itself, with the content type `application/octet-stream`. If the address starts with `/api`, it needs the session or token like any other. Otherwise it is one in a bucket that works for five minutes, and must not get them. A file that no comment or text of the issue names within a week is removed |
| `GET /issues/:key/attachments/:id` | One file, or a redirect to it. Its address is the `url` of an entry in a comment's `attachments`, which is null for those from before files were kept. Without a redirect it takes a `Range` |

#### Mentions

`@username` in a comment, or in the description of an issue, mentions the member with that username and notifies them. Those between backticks or in a fenced block of code do not count, and neither do people outside the workspace. When a description changes, only those it has never mentioned before are notified. The `activity` then has an entry `mentioned`, with their usernames as the `target`.

#### Pictures and videos

Descriptions and comments are Markdown. To show a picture or video within one, upload it to the issue and refer to it like to any picture, by the `id` of the issue and that of the file:

```markdown
![A name](/api/issues/<issue id>/attachments/<file id>#1280x720)
![A name](/api/issues/<issue id>/attachments/<file id>#video=1280x720)
```

What follows the `#` is optional for pictures. It says how large it is in pixels, so that the page can leave room for it. PNG, JPEG, GIF, WebP, AVIF, MP4, WebM and MOV are shown, going by the name that was uploaded. Any other file can be linked to: `[report.pdf](/api/issues/…)`. Pictures from other servers are only shown as a link, as loading one would tell its server who is reading.

A file that a saved text has shown is kept until its issue is deleted, even if the text changes. If other issues in the workspace or the description of a project show it too, under the same address, it stays for as long as they do. It can be opened by whoever sees the issue it was uploaded to, or any text that shows it, also if the issue is in a [public project](#public-projects), where readers only see its name.

#### Statuses

Every status belongs to a category: `backlog`, `todo`, `in_progress` or `done`. An issue has the category as its `status`, and which of the workspace's statuses it is as `statusId`, `statusName` and `statusPosition`. Issues count as done by category. Moving a status to another category changes the `status` of its issues along with it, but adds nothing to their `activity`.

To create or move an issue, send a `statusId`. With only a category as the `status`, it gets the first status of that category, unless it is in the category already. A new issue without either gets the first one of `todo`.

#### Sub-issues

A sub-issue is an ordinary issue with a parent, which can be in another team of the same workspace. There is only one level. A `parentKey` is refused with 400 if:

- no issue in the workspace has that key or id
- it is the issue itself, or a sub-issue
- the issue to be moved has sub-issues itself

Deleting a parent keeps its sub-issues, without a parent. Finishing all of them does not change the parent's status. The `activity` of a sub-issue has an entry `parent_set` when it gets a parent, and `parent_removed` when it loses it, with the key of the parent as the `target`. A sub-issue does not follow its parent into a project, or into a public one.

#### Relations

An issue has three lists of other issues in the same workspace, each with their `id`, `key`, `title` and `status`: `blockedBy` has to be finished first, `blocking` waits for this one, and `related` just has to do with it. They are only part of a single issue, not of lists.

Two issues have at most one relation, which shows on both. Setting another one, from either side, takes its place. Setting one that is there already, or removing one that is not, changes nothing. An issue cannot have a relation with itself (400), and issues that do not exist are answered with 404. Relations to issues that you cannot see are left out. Relations are only shown: nothing keeps a blocked issue from being finished, and blockers may form a circle.

The `activity` of both issues has an entry when a relation is added or removed: `blocked_by_added`, `blocking_added`, `related_added`, and the same with `_removed`, with the key of the other issue as the `target`. One that takes the place of another only has the entry for the new one. Deleting an issue removes its relations.

### Public projects

Anyone can read these, without a session. They are the only thing that a visitor sees of a workspace, and an issue is there exactly as long as it is in the project and its team is not private. Whatever is not public answers `404`.

| Method and path | Purpose |
| --- | --- |
| `GET /public/projects/:id` | The project with its lead, teams and progress, and up to 500 of its issues, open ones first. `truncated` says if there are more |
| `GET /public/projects/:id/issues/:key` | One issue with its description, activity, comments and linked pull requests. Those in private repositories are left out, and so are those that only mention the issue, unless they were merged or opened with an account that is connected to the workspace. `isAgent` marks what an agent did for the `actor` |

People are shown by name only. Parents, sub-issues and relations are left out, also from the `activity`, as they can be outside the project. So are the entries about [mentions](#mentions).

### Pull requests

See [Pull requests](pull-requests.md). Everyone but guests can read those of the repositories the workspace shows. Whatever acts at the host needs a browser session and the person's own connected account.

| Method and path | Purpose |
| --- | --- |
| `GET /repositories` | The repositories shown |
| `POST /repositories/:id/sync` | Read its list again now (owners only) |
| `GET /repositories/:id/webhook`, `PUT /repositories/:id/webhook` | Have GitLab or Forgejo report changes (owners only). A `newSecret` is shown once |
| `GET /repositories/:id/branches` | Its branches, as your own account sees them |
| `GET /pull-requests?view=&state=&repositoryId=` | List them. `view` is `review`, `created` or `all`; `state` a list of `draft`, `open`, `merged` and `closed`, the first two unless given |
| `GET /pull-requests/find?url=` | The one at an address of the host |
| `GET /pull-requests/:id`, `POST /pull-requests/:id/sync` | What Sprout knows of one, with the `issues` it is about (`id`, `key`, `title`, `status`, and `closes`: whether merging it moves that to Done); read it again now |
| `GET /pull-requests/:id/conversation`, `.../checks`, `.../files`, `.../files/contents?path=&sha=` | Live from the host, or as it was at most a minute ago. If the host says no, the answer is 404 `gone` or 502 `refused`; if it cannot be reached, 502 `provider_failed`. What people wrote is passed on as it is: treat it as untrusted. In a conversation, `agent` is set for a review that [an agent](agents-reviews.md) wrote, and `isByAgent` for its comments on lines |
| `GET /pull-requests/account` | Your accounts at code hosts: `{ hasAccount, accounts }`, each with its `integrationId` and `accountId` |
| `PUT /pull-requests/:id/issues/:key`, `DELETE /pull-requests/:id/issues/:key` | Link and unlink an issue |
| `PUT /pull-requests/:id/reviewed` | Mark a file as reviewed (session) |
| `GET /pull-requests/:id/abilities`, `.../choices`, `PUT .../account` | What you may do there; reviewers and labels to choose from; which of your accounts to use (session) |
| `POST /pull-requests/:id/actions` | Do one thing: `action`, the `headSha` you have seen, the `connectionId` of the account you were shown (from `.../abilities`), and a new `requestId` for each attempt (session). `409 account_changed` if another account would be used by now. `merge` and `enable_auto_merge` of a stacked pull request also need `stack`: the `base`, and the `number` and `headSha` of each one `below`, as `.../abilities` lists them; `409 stack_changed` if that is not what is there just before sending. The host does not compare the ones `below` again, so a later push to one of them can still be merged. `result` is what the host said about this action; `pullRequest` is what is there now, unless `isFresh` is false |
| `GET /pull-requests/:id/actions/:actionId` | What became of a merge that was `pending` (session) |
| `POST /pull-requests` | Open one, with the `connectionId` that `GET /repositories/:id/branches` gives as `account` (session) |
| `GET /pull-requests/actions?scope=mine\|workspace` | What was done from Sprout; everyone's for owners (session) |

### Your agent accounts

Signing in to Claude Code or Codex with your own account, where a runner is set up. Only for browser sessions. See the design for [Claude Code](agents-design.md#4-signing-in-to-claude) and [Codex](agents-design.md#codex). `:agent` is `claude` or `codex`.

Everything that changes the account needs the `revision` from the `GET` that the person was looking at: in the body of a `POST`, or as `?revision=<revision>` for a `DELETE`. It is a string to send back as it is, and also names whose account it is. If the account has changed since, for example in another tab, or someone else has signed in to Sprout in that browser, the answer is 409 and nothing is done.

| Method and path | Purpose |
| --- | --- |
| `GET /account/agents` | Whether agents are `installed`, and `claude` and `codex`, each null if it is not there: its `revision`, `status`, `kind` of account, `expiresAt`, and the latest `signIn` attempt with its `id`, `state` and the program's `output`, unless it succeeded. The state `unknown` means that it has ended, but a sign-in may have been saved |
| `POST /account/agents/:agent/sign-in` | Start signing in (`method` and `revision`). The methods are `subscription`, and for API billing `console` with Claude Code and `api_key` with Codex |
| `POST /account/agents/:agent/sign-in/code` | Hand over the `code` that Anthropic shows, or the API key for Codex, with the `revision`. It goes to the program, and Sprout does not store it. With a ChatGPT plan nothing is handed over: the code in the `output` is entered at OpenAI |
| `POST /account/agents/:agent/sign-in/cancel` | Cancel the attempt (`revision`). 409 if it has already ended without connecting the account |
| `DELETE /account/agents/:agent/sign-in?revision=<revision>` | Clear away an attempt that has ended. One whose state is `unknown` stays, and one that is under way is refused with 409 |
| `DELETE /account/agents/:agent?revision=<revision>` | Sign out and delete the sign-in. Answers with what the program said (`output`) |

### Agents

[Agents](agents-design.md) are off by default. They can work on an issue or review a pull request, and publish what they do as draft pull requests in [public repositories on github.com](agents-publishing.md). Only for browser sessions. The settings are for workspace owners.

Every request here needs the header `X-Sprout-Viewer: <user id>.<workspace id>`: whom the page showed as signed in when it read something or asked the person. That includes a `GET`, so that a page never adds what one person may read to what another one was shown. If that is not who is signed in by now, the answer is 409 `viewer_changed` and nothing is done. It never gives anyone a permission.

| Method and path | Purpose |
| --- | --- |
| `GET /agents/settings` | Whose settings they are (`workspaceId`), whether agents are installed (`isInstalled`) and `enabled` in the workspace, the two risky switches (`allowPrivateToPublic`, `allowWorkflowChanges`), whether another agent reviews a run's drafts (`reviewDrafts`), its `excludedRepositories`, and all `repositories` it shows, with the `problem` if agents cannot use one |
| `PATCH /agents/settings` | Change any of `enabled`, `allowPrivateToPublic`, `allowWorkflowChanges` and `reviewDrafts` |
| `GET /agents/protection` | For each repository that agents may use, by its id, whether its main branch only changes through pull requests: `protected`, `missing` or `unknown` |
| `POST /agents/excluded-repositories` | Keep agents out of a repository the workspace shows (`repositoryId`). It stays excluded if it is hidden and shown again |
| `DELETE /agents/excluded-repositories/:id` | Let them use it again. `:id` is that of the exclusion, not the repository |
| `GET /agents/runs?issueKey=<key>` | What an issue's page shows: whether agents are on (`isOn`), the `repositories` they may use, and the `run` that matters most now |
| `POST /agents/runs/preview` | The exact text (`input`) that an agent would be sent about an issue (`issueKey`, optional `note`, optional `agent`), its `authors`, what comes between it and a note (`beforeNote`), and whose `account` it would publish with. `repositories` are all it could use, each with whether it can publish there (`canPublish`) or why not (`publishProblem`), and the main branch's `protection`. That is null where nobody asked, because nothing would be pushed. `leftOut` names those that agents may use and this run could not, and `why` (`other_account`, `no_access` or `empty`). `keepsPrivateApart`: whether opening a private one ends publishing to public ones. `agent` is the program that would do it (`claude` or `codex`): the one asked for, or one the person is signed in to. `agents` are all that are installed, with whether each is connected (`isConnected`) and `models` to suggest, and `agentKind` is the kind of account. `accounts` names exactly which sign-in to that program (`agent`) and which connection (`connectionId`) it would use. `reviewsDrafts`: whether another agent then reviews its drafts with the same accounts. Starts nothing |
| `POST /agents/runs` | Start work: the same fields, with the `agent` that was shown (`claude` if left out) and an optional `model`, the `input`, the `accounts` and `reviewsDrafts` (false if left out) that were shown, and a new `requestId` for each press of the button. Publication is limited to what was shown for each repository, even if it becomes public or writable later. 409 `input_changed` if the issue or the repository permissions in the prompt have changed since, and `accounts_changed` if it would use other accounts by now, and `reviews_changed` if whether its drafts are reviewed is no longer as shown |
| `GET /agents/runs/follow-up?pullRequestId=<id>` | What a pull request's page shows: the last `run` on it, or null if no agent opened it |
| `POST /agents/runs/follow-up/preview` | What an agent would be told if it were sent back to a pull request (`pullRequestId`, optional `agent`). Without an `agent` it is that of the run before, if the person is signed in to it, and `model` is that run's. `parts` are pieces of text, to be joined by an empty line. Those with an `id` can be left out, and `isOutsider` says that someone outside the repository wrote it. `returnsToDraft` if the pull request is ready for review, and `hasIssue` if the agent can comment on its issue. `issue` is that issue's `key` and the `authors` of what is sent of it, or null. The rest is as for `/agents/runs/preview`. Starts nothing. 409 with the reason if it is not possible, such as `already_running`, `frozen`, `not_open` or `unclear_push` |
| `POST /agents/runs/follow-up` | Send it back: `pullRequestId`, the `agent` and `model` as for `/agents/runs`, an optional `note`, the ids that are `leftOut`, and `returnsToDraft` and `accounts` as shown. `input` is the text as shown, and `requestId` a new one for each press of the button. Makes the pull request a draft if it is not. 409 `input_changed` or `pull_changed` if things are no longer as shown, and `nothing_to_do` without any part or note |
| `GET /agents/reviews?pullRequestId=<id>` | What a pull request's page shows: whether an agent can be asked now (`canAsk`), and the `run` of its latest [review by an agent](agents-reviews.md) |
| `POST /agents/reviews/preview` | Whose `account` a review of this pull request (`pullRequestId`, optional `agent`) would be posted with, and the `agent`, `agents`, `agentKind` and exact `accounts` as for `/agents/runs/preview`. Starts nothing |
| `POST /agents/reviews` | Ask for the review: the `pullRequestId`, the `agent` and `model` as for `/agents/runs`, the `accounts` that were shown, and a new `requestId` for each press of the button. 409 `already_reviewing` if one is not over yet, and `not_open` if the pull request is closed or merged |
| `GET /agents/runs/:id` | Its `kind` (`work` or `review`), the `agent` that does it (`name`, `title` and the `model`, null if none was chosen), and for a `review` the pull request, the `commit`, the `verdict` (`no_issues` or `changes_needed`) and number of `findings` once posted, and whether it `isOutdated`. Its `state` (`queued`, `preparing`, `working`, `done`, `failed`, `stopped` or `timed_out`), whether it `isStopping`, who started it and when. `follows` has the `number` of the pull request it goes on with and the run before (`runId`), or is null. Also its `issue`, how many repositories it may open by itself (`canOpen`, 0 if it has had its only one from the start), and the `repositories` it has opened, with the pull requests that the workspace shows. `endReason` and `hasUnclearPush` are only for the starter and owners, and `warnings` and `needs` (`sign_in`) only for the starter |
| `GET /agents/runs/:id/log?after=<sequence>` | What the agent said and did since an entry (`events`), and its `pushes` and `branches`. `isOver` once there will be no more. For the starter and owners whose own account at the code host can read every repository the run opened. Everyone else gets only `hidden`, with the `reason` |
| `GET /agents/runs/:id/protection` | The `protection` of the branches it started from. Empty for people who cannot manage it |
| `POST /agents/runs/:id/stop` | Stop it. For the starter and owners |
| `GET /agents/runs/:id/unclear-push` | The push of which nobody knows how it ended: its `id`, the `repository`, whether you `canSettle` it, and for each branch where the run had left it (`before`), where it was to go (`pushed`) and where it is (`now`). For the starter and owners, read with their own account at the code host. 404 `nothing_unclear` if there is none |
| `POST /agents/runs/:id/unclear-push` | [Settle it](agents-publishing.md#settling-an-unclear-push): its `id`, whether the branches are from this run (`isOurs`), and the `branches` as they were shown (`name`, `commit`). 409 `branches_changed` if one has moved since |

### Notifications

| Method and path | Purpose |
| --- | --- |
| `GET /notifications` | The signed-in user's inbox, newest first. The `type` of those about issues is `assignment`, `mention`, `comment` or `status`, and `eventId` is the entry in the issue's `activity` that it is about. `agentRunId` is set if an agent did it for the `actor`. With `?include=pull_requests` also those about pull requests, which have `pullRequest` and `event` instead of `issue`, and with `?include=pull_requests,agents` those about agents' runs you started, which have `run` and `event` (`finished`, `failed` or `needs_you`) |
| `PATCH /notifications/:id` | Mark one read or unread |
| `POST /notifications/read-all` | Mark all read |
| `DELETE /notifications/:id` | Delete one |
| `DELETE /notifications?scope=all\|read` | Delete all, or only those already read |

A `POST` with no body must still send `Content-Type: application/json` when it does not come from a browser; otherwise the cross-site request check rejects it.

Sign-in, sign-up, password checks, app registration and token requests are rate limited. Going over a limit answers `429` with a `Retry-After` header.

The endpoints are defined in [`apps/api/src/routes`](../apps/api/src/routes).
