# API

All endpoints are under `/api` and speak JSON. Errors look like `{ "error": { "code", "message" } }`. Everything except `/api/auth/*` and `/api/health` needs the session cookie that sign-in sets.

| Method and path | Purpose |
| --- | --- |
| `POST /auth/sign-up` | Create an account and its workspace; signs in |
| `POST /auth/sign-in`, `POST /auth/sign-out` | Start and end a session |
| `GET /auth/session` | The signed-in user and workspace |
| `GET /teams`, `POST /teams`, `POST /teams/:id/join` | List, create and join teams |
| `GET /members`, `GET /labels`, `GET /projects` | Options for issue properties |
| `GET /issues?teamId=` | List issues, optionally for one team |
| `POST /issues` | Create an issue |
| `GET /issues/:key`, `PATCH /issues/:key` | Read and change one issue |
| `POST /issues/:key/comments` | Add a comment, or a reply with `parentId` |

The endpoints are defined in [`apps/api/src/routes`](../apps/api/src/routes).
