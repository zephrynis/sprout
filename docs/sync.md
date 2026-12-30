# Sync

The web app keeps a copy of the open workspace and works from that. The API tells it what changed, usually within a second. Lists, filters and counts make no requests, edits show at once, and a reload shows what was there before the network answers.

Sprout opens without a connection, and shows what is synced as it last was, with a bar below that says so. What is not, such as the description of an issue, needs a connection, and so does changing something: without one, the app says so and nothing is changed.

## What is synced

| Entity | Who gets it | Notes |
| --- | --- | --- |
| `status`, `label`, `member` | Everyone in the workspace | Guests get no email addresses but their own |
| `team`, `project`, `issue` | Whoever [sees the team](team-access.md), or one of the project's | Issues come without their description |
| `repository`, `pull` | Everyone in the workspace except guests | What lists show. Every open pull request, the 500 finished ones that changed last, and those your inbox is about |
| `notification` | Only the person it is for | The latest 1000 |
| `preferences` | Only the person themselves | One row, with their id. Missing until they choose something |
| `run` | Everyone except guests who sees the team of its issue | Only that it changed. That one is gone is told to everyone except guests, as its issue is no longer known. Pages about agents read it again from its own endpoint |

An issue's description and timeline, and the top of a pull request's page, are read when someone opens them, and again when their row changes. The rest of that page, such as the conversation, the changes and the checks, and agents' logs are never synced: whether someone may read those is asked at the code host each time. Other settings, apart from members, statuses and labels, and [public pages](api.md) do not use any of this.

**A row holds its own data and the ids of others, never their names.** Issues name their assignee by id, and notifications their issue. So a change to one item is one row, and the triggers of its own table are enough to notice it. The few exceptions, such as the name of a project's lead, have a trigger of their own.

## How a change is noticed

In `apps/api/drizzle`, the migration `sync` adds two tables and the triggers that fill them. `sync_access` and `private_teams` replace some of them, and `issue_relations` and `preferences` add one each.

- `sync_heads` has one row for each workspace, with its `version`. Every transaction that changes something synced raises it by one.
- `sync_changes` has one row for each item that ever changed, with the version of its latest change. It points at the item and holds nothing of it, so it does not grow with every edit. A deleted item keeps its row for 30 days, marked as deleted. `pruned_to` in `sync_heads` is the highest version that was removed.

Triggers do this rather than the code that writes, so that REST, the MCP server, agents and workers are all covered, and deletes that follow from a foreign key as well.

They are **deferred**, so they run right before the commit. The row in `sync_heads` is locked only from then until the transaction is over, and it is always the last lock taken. Both matter:

- Versions follow the order of commits. With a sequence, someone who has read version 42 could miss 41, because that one was committed later.
- Nobody waits for a lock while a transaction does something slow, such as asking a code host.

A transaction that changes several workspaces has to take those locks in a fixed order. `lockHeads` does that; call it last.

### Adding a table or a column

- A new column of a synced table needs nothing: triggers fire for every column that they do not name as noise.
- A column that changes all the time and is not synced, such as when a repository was last read, belongs in the list of noise of its trigger.
- Something new in a row that comes from another table needs a trigger on that table.
- A trigger that reads other rows to find out what to touch, or whether to, locks `sync_heads` before that, in a statement of its own, as `sync_user` does. It would miss what someone else commits while it waits for that lock. Only where nobody can change those rows meanwhile is there no need to.

Forgetting this, apart from the lock, fails the API's tests. While they run, a stand-in for the web app follows every workspace, and after each request its copy has to equal one that was read from scratch.

### Who may see what

**A copy at version 42 is exactly what its viewer may see at version 42.** Three things keep that true:

- `show` in `entities.ts` decides what of a row a viewer gets, or that they get none of it. It goes by the `Viewer`, which `readViewers` reads in the same snapshot as the rows, and never by what the request was signed in with.
- A row that changed and is not shown is sent as deleted, so it leaves the copies of those who could see it before. Everyone else hears its id and when it changed, but nothing of it. A row with a `user_id` in `sync_changes` is only mentioned to that person.
- When what a person may see changes, but the rows do not, a trigger touches `access` for them: `sync_touch(workspace, 'access', person, false, person)`, or `sync_touch(workspace, 'access', workspace, false)` for everyone in it. Whoever has a copy from before that is sent a `reset`, and reads everything again. Today that is a new role, joining the workspace again, a team that becomes private or stops being it, and for one person that they are put in a private team or taken out of it, or for a guest any team.

[Private teams and guests](team-access.md) are such a rule. The API's own is in `access.ts`, and the `Viewer` has the teams that it lets someone see. Another rule needs all of these:

1. What it goes by in `Viewer` and `readViewers`, such as the ids of the teams someone may see.
2. The check in `show` of every kind it affects, for the row and for the ids in it, such as a project's `teamIds`. `first` has to leave out the same rows, so that they do not take up its limit.
3. A trigger on what `Viewer` is read from, which touches `access` for everyone it changes for. When a team becomes private, that is everyone in the workspace, and all of them read everything at once. A team that is created or deleted needs none, as its rows are sent anyway.
4. A trigger on what `load` reads from other tables for the check, which touches the row, such as when the issue of a notification has another team.
5. Another `SYNC_SCHEMA`, in the API and in the web app. Copies made without the rule are then read anew. Nothing else would correct them.

The rule about locking above holds for the triggers of 3 and 4. Forgetting 3 or 4 fails the tests as well, wherever a test changes who may see something. This covers only the copy. Every other endpoint has to check for itself, and one that takes a whole list of ids has to keep those that the person cannot see.

A browser that is closed or offline keeps what it saved until it has asked again.

## Endpoints

All of them need a browser session, and say whom the page shows: `X-Sprout-Viewer: <user id>.<workspace id>`, or `viewer` in the address of the stream. If someone else is signed in by now, or another workspace is open, they answer `409 viewer_changed`. Versions of two workspaces look alike, so this is what keeps them apart. The header works for every other endpoint as well, and the app sends it with every change that goes through `lib/sync`, and with everything about agents.

### `GET /api/sync/bootstrap`

Everything, read at one moment.

```json
{ "schema": 4, "epoch": "…", "version": 41, "rows": { "team": [], "label": [], "member": [], "project": [], "issue": [], "repository": [], "pull": [], "notification": [], "preferences": [] } }
```

### `GET /api/sync/changes?since=41&epoch=…&schema=4`

What changed after that version.

```json
{ "from": 41, "to": 43, "rows": { "issue": [] }, "deleted": { "label": ["…"] }, "touched": { "run": ["…"] } }
```

Entities without changes are left out. Rows are whole and as they are at version `to`, so applying an answer twice does no harm. A client applies one only if `from` is not above the version it has.

It answers `{ "reset": true, "schema": 4 }` if it cannot tell: `since` is older than what was removed or newer than the workspace, too much has changed, the person may see something else than they could then, or `epoch` or `schema` is another one. The client then reads everything again.

### `GET /api/sync/stream?since=41&epoch=…&schema=4&viewer=…`

The same as server-sent events, for as long as the page is visible.

| Event | Data |
| --- | --- |
| `change` | As `changes` answers it |
| `reset` | As `changes` answers it. The stream ends |
| `gone` | `{ "reason": "…" }`: `signed_out`, `left` for the workspace, or `viewer_changed` if the session is in another workspace now. The stream ends |
| `ping` | `{ "version": 43 }`, every 20 seconds |

### Writes

Every other endpoint that changes something for a browser session answers with `X-Sync-Version`: a version that includes the change. The app shows its own change until the synced copy has reached that.

`POST /api/issues` takes an `id` made by the client. Sending the same one again answers with the issue that was made. Wherever the API takes the key of an issue, it also takes its id.

## Rows

```ts
interface Rows {
  team: { id; name; key; icon; color; closeOnMerge: boolean; nextIssueNumber: number; joined: boolean; memberIds: string[]; createdAt }
  status: { id; name; category; position: number }
  label: { id; name }
  member: { id; name; email; username: string; jobTitle: string | null; avatarUrl: string | null; role: 'owner' | 'member'; joinedAt }
  project: { id; name; description; status; targetDate: string | null; publicSince: string | null; createdAt; lead: { id; name } | null; teamIds: string[] }
  issue: { id; key; teamId; title; status; statusId; priority; assigneeId: string | null; projectId: string | null; parentId: string | null; deadline: string | null; labelIds: string[]; blockedByIds: string[]; blockingIds: string[]; relatedIds: string[]; createdAt; updatedAt }
  repository: { id; name; url: string | null; private: boolean; defaultBranch: string | null; connectionId; integration: { id; name; provider }; isRead: boolean; error: string | null }
  pull: {
    id; repositoryId; number: number; title; url: string | null; state: 'draft' | 'open' | 'merged' | 'closed'; author: { id; name } | null
    reviewers: { id; name; state }[]; additions: number | null; deletions: number | null; coreAdditions: number | null; coreDeletions: number | null
    reviewState; checksState; autoMerge: boolean; labels: string[]; openedAt; updatedAt; issueIds: string[]
  }
  notification: { id; read: boolean; createdAt } & (
    | { type: 'assignment' | 'mention' | 'comment' | 'status'; issueId; eventId; actor: { id; name } | null; agentRunId: string | null; isReply: boolean; target: string | null; excerpt: string | null }
    | { type: 'pull_request'; event; actor: { id: null; name } | null; pullRequestId }
    | { type: 'agent'; event: 'finished' | 'failed' | 'needs_you'; issueId: string | null; run: {
        id; kind: 'work' | 'review'; issueKey; state; verdict: string | null; endReason: string | null; hasUnclearPush: boolean
        startedAt: string | null; endedAt: string | null; follows: number | null
        repositoryIds: string[]; pulls: { repositoryId; number: number }[]
      } }
  )
  preferences: { id; theme: Theme | null; importedTheme: Theme | null }
}
```

Times are ISO 8601, dates `YYYY-MM-DD`, and whatever has no type above is a string. The `status` of an issue is the category of the one that `statusId` names. `excerpt` is the start of a comment. A `Theme` is what Visual Studio Code reads from a file: `{ id; name; type: 'dark' | 'light'; colors?; tokenColors? }`. `isRead` says whether a repository's pull requests have been read for the first time. Its `error` is only spelled out for owners.

When a `repository` is deleted, so are its pull requests, which need not be mentioned one by one. Clients drop them.

## In the API

`apps/api/src/sync/`

- `entities.ts` reads each kind of row, and makes it what one viewer may see.
- `changes.ts` reads everything, or what changed since a version. Each read is one snapshot.
- `hub.ts` keeps the open streams. Each API process listens for `sprout_sync` in Postgres on a connection of its own, reads what changed in that workspace once, and sends it to everyone who has it open. It also compares versions every 15 seconds, in case a notification got lost or a pooler keeps them from arriving.
- `prune.ts` removes deleted items after 30 days.

## In the web app

`apps/web/src/lib/sync/` keeps the copy. Pages only use what its `index.ts` exports: hooks that read, and hooks that change something. Signing in and out, and starting the app, go through `browser.ts`.

A change made here is laid on top of the copy, and stays there until the copy has it. So the rows are always exactly what the API sent, and a change that is refused only has to be lifted off again. Changes to the same item are sent one after the other. A new issue has its id from the start, and shows the key it will most likely get. Everything addresses it by its id.

Each visible tab has its own stream, and closes it when it is hidden. If nothing has arrived for 45 seconds, not even a `ping`, something on the way holds the stream back, as some proxies do. The app then asks for `changes` every few seconds until a stream works again.

The page itself is kept by a service worker, `apps/web/service-worker.js`, once someone has signed in. It asks the server for the page first, and opens the kept one if there is no answer within three seconds, or only one from a proxy that cannot reach Sprout. It never touches `/api`. The build tells it which files to keep: the whole app, but not the languages and themes of the diff viewer or the names of emoji. It needs HTTPS, except on localhost, and the development server goes without it.

The copy is saved in IndexedDB, one database for each person and workspace. It is deleted when they sign out, when someone else signs in and when they have left the workspace. A copy that has not been confirmed or changed for a week is replaced by a new one.

## Running it

- **Proxies** in front of Sprout should not buffer `/api/sync/stream`. The API asks them not to, with `X-Accel-Buffering: no`, which nginx follows. If one does anyway, changes arrive a few seconds later.
- **PgBouncer** in transaction mode does not pass on notifications. Changes then take up to 15 seconds.
- **After restoring a backup**, run `node src/db/restored.ts` in the API container once. Versions start again from an earlier one, and this makes every browser read everything anew instead of mixing the two.
