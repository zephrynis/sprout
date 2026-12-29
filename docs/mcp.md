# MCP server

Sprout has a built-in [Model Context Protocol](https://modelcontextprotocol.io) server, so AI assistants such as Claude can read and update your issues. It is part of the API: there is nothing extra to run.

- **Address:** `https://<your Sprout host>/api/mcp` (in development, `http://localhost:5173/api/mcp`)
- **Transport:** Streamable HTTP
- **Sign-in:** OAuth. The client opens Sprout in your browser and you approve it there. An API token also works, for clients that cannot do that.

## Connect a client

Add the address as an MCP server. The first time the client connects, it opens Sprout in your browser. Sign in if you need to, pick the workspace, and choose **Allow**.

For Claude Code:

```sh
claude mcp add --transport http sprout https://sprout.example.com/api/mcp
```

Then run `/mcp` inside Claude Code and choose to authenticate.

For clients configured with JSON:

```json
{
  "mcpServers": {
    "sprout": { "type": "http", "url": "https://sprout.example.com/api/mcp" }
  }
}
```

A connected app acts as you in the one workspace you chose. Connected apps are listed under **Account settings → Security & access** (from the profile menu, bottom left), where you can disconnect them. Removing someone from a workspace disconnects their apps for it.

### Using a token instead

For a client that cannot open a browser, create a token under **Account settings → Security & access** while in the workspace you want to connect, and have the client send it as a header:

```sh
claude mcp add --transport http sprout https://sprout.example.com/api/mcp \
  --header "Authorization: Bearer sprout_..."
```

The token is shown once. It can do what you can do in that workspace, so treat it like a password. It also sees only what you see: nothing of [private teams](team-access.md) you are not in, and for a guest only their teams.

## Tools

| Tool | What it does |
| --- | --- |
| `get_workspace` | The workspace, who the token acts as, and its teams, members, statuses, labels and projects, and which of those are public |
| `list_issues` | Lists issues, filtered by team, status, priority, assignee, label, project, parent or search text |
| `get_issue` | One issue in full, with its parent or sub-issues, relations, activity, comments and replies |
| `create_issue` | Creates an issue in a team, or a sub-issue with `parent` |
| `update_issue` | Changes an issue's title, description, status, priority, assignee, labels, project, deadline or parent |
| `add_comment` | Comments on an issue, or replies to a comment |
| `delete_issue` | Permanently deletes an issue, with its comments and activity. Its sub-issues are kept |
| `create_project` | Creates a project, with an optional description, status, lead, target date and teams |
| `update_project` | Changes a project's name, description, status, lead, target date or teams |
| `create_label` | Creates a label |
| `create_team` | Creates a team with an ID of your choosing, and joins you to it |
| `list_notifications` | The inbox of the person the token acts as |
| `list_pull_requests` | Pull requests of the repositories the workspace shows, or only those you opened or should review |
| `get_pull_request` | One in full: state, checks, changed files, description, comments, reviews and threads |
| `get_pull_request_diff` | Its changes, for all files or some |

`create_issue`, `update_issue` and `add_comment` answer with a short summary rather than the whole issue, so filing or moving many issues in a row stays cheap. Use `get_issue` to read one in full.

Tools take the names people use: a team's ID (`ENG`), a person's name or email (or `me`), and status, label and project names. For a status they also take a category (`backlog`, `todo`, `in_progress` or `done`), which stands for the first status in it. An issue that is in the category already stays where it is. Names made with `create_project`, `create_label` and `create_team` work in the issue tools straight away. `@username` in a comment or an issue's description mentions a member; `get_workspace` lists the usernames. Changes made through MCP show up in the issue's activity and send the same notifications as changes made in the app.

`delete_issue` cannot be undone, so MCP clients that ask before running destructive tools will ask before this one. There are no tools yet for renaming or deleting labels, or for deleting projects or teams, because the API has no endpoints for them. Teams can be renamed in their settings in Sprout.

**An assistant cannot move an issue into a public project**, because that shows the issue and its comments to anyone on the internet. A person has to do it in Sprout. It can create issues there, and change and comment on those that are already public.

**Pull requests can only be read.** There are no tools to comment on, review or merge one, and an assistant's token is refused by the API as well. What is written in a pull request comes from outside, and could be meant to talk an assistant into approving it.

## Notes for operators

- **Set `PUBLIC_URL`** to the address people open Sprout at (for example `https://sprout.example.com`) when a proxy in front of Sprout terminates TLS. The API puts this address in the sign-in links it gives to clients; without it, it uses the address it sees on the request, which may say `http` behind such a proxy. The Helm chart sets it from the ingress host, or from `publicUrl`.
- Clients find out how to sign in from `/.well-known/oauth-protected-resource` and `/.well-known/oauth-authorization-server`. The bundled Caddy configuration and Helm chart forward these to the API. If you run your own proxy, forward `/.well-known/oauth-*` as well as `/api/*`.
- Any app can register itself as a client (dynamic client registration), as MCP expects. A registered app has no access until someone approves it, and Sprout cannot verify an app's name, which the approval page says. Access tokens last an hour and are renewed with a refresh token; an app unused for 60 days has to be connected again.
- The endpoint is stateless and answers each request with plain JSON, so it needs no sticky sessions and works across several API replicas.
- It never accepts a browser's session cookie, so a web page cannot reach it through a signed-in browser.
- The MCP server is in [`apps/api/src/mcp.ts`](../apps/api/src/mcp.ts) and the OAuth server in [`apps/api/src/routes/oauth.ts`](../apps/api/src/routes/oauth.ts). Each tool calls the REST API in-process, so both share the same validation and permissions.
