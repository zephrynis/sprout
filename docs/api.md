# API

All endpoints are under `/api` and speak JSON. Errors look like `{ "error": { "code", "message" } }`. Everything except `/api/auth/*` and `/api/health` needs the session cookie that sign-in sets.

### Accounts

| Method and path | Purpose |
| --- | --- |
| `POST /auth/sign-up` | Create an account with a new workspace (`workspaceName`) or by joining one (`inviteToken`); signs in |
| `POST /auth/sign-in`, `POST /auth/sign-out` | Start and end a session |
| `GET /auth/session` | The signed-in user, current workspace and role |
| `GET /auth/invites/:token` | The workspace an invite link leads to; needs no session |

### Workspaces, members and invites

| Method and path | Purpose |
| --- | --- |
| `GET /workspaces` | Workspaces the user belongs to |
| `POST /workspaces/switch` | Point the session at another of them |
| `GET /members` | People in the current workspace |
| `DELETE /members/:userId` | Remove a member (owners only) |
| `GET /invites`, `POST /invites`, `DELETE /invites/:id` | List, create and revoke invite links (owners only) |
| `POST /invites/accept` | Join an invite's workspace as the signed-in user |

### Teams, labels and projects

| Method and path | Purpose |
| --- | --- |
| `GET /teams`, `POST /teams`, `POST /teams/:id/join` | List, create and join teams. Creating takes a `name` and a `key`: the team's ID, 2 to 10 letters and digits, unique in the workspace |
| `GET /labels`, `POST /labels` | List and create labels |
| `GET /projects`, `POST /projects` | List and create projects |

### Issues

| Method and path | Purpose |
| --- | --- |
| `GET /issues?teamId=` | List issues, optionally for one team |
| `POST /issues` | Create an issue |
| `GET /issues/:key`, `PATCH /issues/:key`, `DELETE /issues/:key` | Read, change and delete one issue |
| `POST /issues/:key/comments` | Add a comment, or a reply with `parentId` |

### Notifications

| Method and path | Purpose |
| --- | --- |
| `GET /notifications` | The signed-in user's inbox, newest first |
| `PATCH /notifications/:id` | Mark one read or unread |
| `POST /notifications/read-all` | Mark all read |
| `DELETE /notifications/:id` | Delete one |
| `DELETE /notifications?scope=all\|read` | Delete all, or only those already read |

A `POST` with no body must still send `Content-Type: application/json` when it does not come from a browser; otherwise the cross-site request check rejects it.

The endpoints are defined in [`apps/api/src/routes`](../apps/api/src/routes).
