<div align="center">
  <img src="apps/web/public/favicon.svg" alt="" width="72" height="72" />
  <h1>Sprout</h1>
  <p><strong>The open-source project manager that doesn't have a paywall.</strong></p>
  <p>Issues, projects and teams in one fast app that you host yourself.</p>

  <p>
    <a href="https://github.com/zephrynis/sprout/actions/workflows/ci.yaml"><img src="https://github.com/zephrynis/sprout/actions/workflows/ci.yaml/badge.svg" alt="CI status" /></a>
    <a href="https://github.com/zephrynis/sprout/actions/workflows/images.yaml"><img src="https://github.com/zephrynis/sprout/actions/workflows/images.yaml/badge.svg" alt="Images workflow status" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT license" /></a>
  </p>

  <p>
    <a href="#quick-start">Quick start</a> ·
    <a href="#features">Features</a> ·
    <a href="#deployment">Deployment</a> ·
    <a href="#documentation">Documentation</a> ·
    <a href="https://plan.zephrynis.me/public/58c08d56-24b4-4ac3-a0b1-2013168c5c01">Roadmap</a>
  </p>
</div>

<p align="center">
  <img src="docs/screenshots/issues.jpg" alt="A team's issues in Sprout, grouped by status" width="100%" />
</p>

> [!NOTE]
> Sprout is in early development. Accounts, workspaces, teams, issues, projects and notifications work end to end and are saved in Postgres. Some pages, such as docs and triage, are still placeholders. See the [roadmap](https://plan.zephrynis.me/public/58c08d56-24b4-4ac3-a0b1-2013168c5c01) for what's done and what's planned.

## Features

**Working today**

- **Issues** — create, edit, filter and delete issues with status, priority, assignee, deadline, labels and project, as a list or on a board with a column per status, and split them into sub-issues. Each workspace decides which statuses there are.
- **Teams** — organise work by team, each with its own issue list and issue keys such as `ENG-142`.
- **Projects** — group issues into projects with a status, lead and target date, and follow their progress across teams. Share one with a link that anyone can read, if your administrator allows it.
- **Rich text** — descriptions and comments are formatted as you type, with checklists, tables, code, and pictures and videos that you paste or drop in. They are kept as Markdown.
- **Activity and discussion** — every issue has a timeline of changes, with comments, threaded replies, @mentions and file attachments.
- **Keyboard and command menu** — work through lists, issues and the inbox without the mouse, change several issues at once, and undo it. Press `?` for the shortcuts, or `Ctrl`/`⌘` `K` to search and run commands.
- **Inbox** — notifications when you are assigned an issue, when someone mentions you, comments or replies, and when an issue you are involved in changes status.
- **Themes** — dark and light themes to choose from, and any Visual Studio Code theme on [Open VSX](https://open-vsx.org), which also colours the code in pull requests.
- **Installable** — add Sprout to your phone or computer from the browser's menu. It opens in a window of its own, and without a connection it shows your issues and projects as they last were.
- **Workspaces and invites** — invite people with a link, manage members, and switch between the workspaces you belong to. Make a team private to the people in it, or invite guests who only see the teams you give them.
- **Single sign-on** — sign in through any OpenID Connect provider, set up from the admin settings, with controls for open sign-up and password sign-in.
- **MCP server** — connect AI assistants such as Claude to your workspace to work with your issues and projects, signing in through the browser or with an API token. If you allow it, they can also start Sprout’s own agents, and Sprout asks you before each run.
- **Self-hosted** — runs with Docker Compose or on Kubernetes with the included Helm chart.

<p align="center">
  <img src="docs/screenshots/projects.jpg" alt="The Projects page in Sprout, with a card showing the progress of each project" width="100%" />
</p>

**Planned**

Docs, triage and more. The [roadmap](https://plan.zephrynis.me/public/58c08d56-24b4-4ac3-a0b1-2013168c5c01) tracks all of it.

## Quick start

You need Docker with Compose (or Podman with `podman-compose`).

```sh
git clone https://github.com/zephrynis/sprout.git
cd sprout
docker compose up --build              # web, API and Postgres
docker compose exec api pnpm db:seed   # optional: adds a demo workspace
```

Open http://localhost:5173. Create an account from the sign-up page, or use the demo sign-in that the seed command prints.

## Deployment

| Method | Guide |
| --- | --- |
| Docker Compose | [docs/deployment.md](docs/deployment.md) |
| Kubernetes (Helm) | [charts/sprout](charts/sprout/README.md) |

Serve Sprout over HTTPS: sign-in does not work over plain HTTP anywhere except localhost.

## Built with

| Area | Technology |
| --- | --- |
| Web app | React, TypeScript, Vite, TanStack Router and Query, Tailwind CSS, [Arc](https://uiarc.dev) components |
| API | Hono on Node.js, TypeScript, Zod |
| Database | PostgreSQL with Drizzle ORM |
| Deployment | Docker, Caddy, Helm |

## Documentation

| Guide | Covers |
| --- | --- |
| [Development](docs/development.md) | Running locally, project layout, checks, database changes |
| [Deployment](docs/deployment.md) | Docker Compose in production and the published images |
| [Helm chart](charts/sprout/README.md) | Installing on Kubernetes |
| [Agents on Kubernetes](docs/agents-kubernetes.md) | Adding agents to that, off by default |
| [Reviews by agents](docs/agents-reviews.md) | What an agent that reviews a pull request does, and what it cannot |
| [API](docs/api.md) | Endpoint reference |
| [Private teams and guests](docs/team-access.md) | Who sees what, everywhere, and what stays visible |
| [Sync](docs/sync.md) | How the web app keeps a copy of the workspace, and hears of changes |
| [Admin settings](docs/admin.md) | Administrators, sign-in rules and single sign-on (OpenID Connect) |
| [Integrations](docs/integrations.md) | Connecting GitHub, GitLab and Forgejo |
| [Pull requests](docs/pull-requests.md) | Reading, reviewing and merging them from Sprout |
| [MCP server](docs/mcp.md) | Connecting AI assistants, and the tools they get |
| [Roadmap](https://plan.zephrynis.me/public/58c08d56-24b4-4ac3-a0b1-2013168c5c01) | What is built, what is not, and known gaps |

## Contributing

Contributions are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) to get started.

## Security

Please report security problems privately, as described in [SECURITY.md](SECURITY.md).

## License

Sprout is released under the [MIT License](LICENSE).
