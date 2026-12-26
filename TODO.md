# TODO

Status of every page and shared piece of UI in `apps/web`, and of the backend in `apps/api`.

Accounts, workspaces, teams, issues and notifications are saved in Postgres through the API.

**Legend**

- `[x]` built
- `[~]` partly built (gaps listed underneath)
- `[ ]` not started
- **REQUIRED** — was the bare minimum before backend work could start. All of these are now done; the reasoning is kept at the bottom.

## App shell

- [x] Sidebar layout with collapse to icons, and a slide-over on small screens
- [x] Workspace menu in the sidebar header
- [x] "Your teams" list with coloured icons and expandable sections
- [x] Join a team / create a team (menu and dialog)
  - The creator chooses the team's ID (2 to 10 letters and digits, unique in the workspace). It prefixes issue keys and appears in the team's address, such as `/teams/ENG/issues`. It cannot be changed afterwards.
- [x] Profile menu in the sidebar footer
- [x] Sidebar navigation — **REQUIRED**
  - Every item is a real link with its own address. Pages that are not built yet say so and link to the page that covers the need today.
  - Teams load from the API, with loading, empty and error states.
  - Inbox shows a count of unread notifications.
- [~] Page header
  - Every page has an app-wide bar holding only the sidebar toggle, above its own header. Decide whether pages own a single header.
- [x] Not-found page and a last-resort error screen
- [~] Root page (`/`) — redirects to the inbox for now; decide whether it should be a home page
- [ ] Command menu / global search
- [ ] Light theme and theme toggle (the app is dark-only)

## Inbox (`/inbox`)

- [x] Notification list with read/unread state and issue state icons
  - Issue notifications are real: assignments, comments, replies and status changes, refreshed every 30 seconds.
  - Pull requests too: reviews, comments, failed checks and merges.
- [x] Resizable list column
- [x] Actions menu: mark all as read, delete all read, delete all
- [x] Show-unread-only toggle and filter by notification type
- [x] Create issue button — opens the create-issue dialog
- [x] Issue preview
  - Shows the selected notification's issue, with a link to the issue page where it is edited.
  - Mark as unread or delete the notification.
- [ ] Small-screen layout has never been tested

## Issues

- [x] Team issues list (`/teams/<team>/issues`) — **REQUIRED**
  - Grouped by status, with search, filters for status, assignee and label, sorting, a "+" per group and a New issue button.
  - Priority, status and assignee can be changed from a row.
  - Search, filters and sorting are kept in the address, so they survive a reload and can be shared.
- [x] Issue page as a standalone route (`/issues/<key>`) — **REQUIRED**
  - Editable, with a delete action behind a confirmation. Labels and projects can be created from their pickers.
  - Lists its sub-issues with their progress, and adds or attaches them. A sub-issue shows its parent, which can be changed or removed.
  - Still missing: moving an issue to another team, editing blockers and related issues.
- [x] Create issue dialog — **REQUIRED**
  - Opened from the inbox button and the issues list. Sets team, title, description, status, priority, assignee and labels, then opens the new issue.
  - Sets the project too. Still missing: a deadline field.
- [x] Workspace-wide Issues page (`/issues`), with the same search and filters
- [ ] Board view of issues
- [ ] Team Triage page

## Pull requests

- [x] Pull requests list (`/pull-requests`): to review, created and all, with filters, and opening one by pasting its address
- [x] Pull request page (`/pull-requests/<id>`): conversation, reviewers, checks, linked issues, and acting as yourself ([docs/pull-requests.md](docs/pull-requests.md))
- [x] Diff viewer: highlighting, unified and split, line comments, files grouped by what they are for, reviewed marks
  - Still missing: groups set by a repository's `.gitattributes`, applying suggestions, one commit at a time.
- [x] Open a pull request, from the list or an issue
- [ ] AI-written guide through a pull request
- [ ] Moving linked issues to Done on merging, as a team setting

## Projects

- [x] Workspace Projects page (`/projects`): every project with its status, progress, target date and lead
- [x] Team Projects page: the projects that belong to a team, with progress counted over that team's issues
  - A project belongs to the teams chosen for it, and to any team whose issue is added to it. Creating one from a team's tab starts it in that team.
- [x] Project page (`/projects/<id>`): editable name, description, status, lead and target date, progress, and its issues
- [x] Create project dialog
  - Still missing: renaming is possible but deleting is not; projects are addressed by id rather than a readable name; no project updates or milestones.

## Docs

- [ ] Team Docs list
- [ ] Doc page (reading and editing)

## Teams

- [ ] Team Home page
- [ ] Team settings (name, icon, colour, members)
  - The create-team dialog asks for a name and an ID; new teams get a default icon and colour.

## Accounts and settings

- [x] Sign in page (`/sign-in`) — **REQUIRED**
  - Signed-out visitors are sent here and returned to the page they wanted afterwards.
  - Still missing: forgot password.
- [x] Sign up / create workspace flow (`/sign-up`) — **REQUIRED**
  - Two steps: account, then workspace name; with an invite link it joins that workspace instead. Still missing: email verification.
- [x] Log out
- [~] Account settings (`/account/...`), opened from the profile menu, with their own sidebar in two groups
  - Account: Profile (picture, full name, username, job title and email) and Security & access (password, sessions, connected apps, API tokens) are built.
  - Sessions lists each browser and device with its last activity and address, and any can be signed out. The address comes from the proxy and is not located on a map; there is no alert for a new sign-in.
  - Connected accounts links and unlinks single sign-on providers, and connects GitHub, GitLab and Forgejo.
  - Placeholders, not built yet: Preferences → General and Appearance. Notifications has switches for pull requests only.
  - Profile pictures show in the sidebar, the profile page and the workspace members list. Still missing: showing them on issues, comments and the inbox, which still use initials.
  - Usernames are saved but not used anywhere yet (meant for mentions).
  - Still missing: deleting your account.
- [x] Workspace settings (`/settings/members`, `/settings/invites`, `/settings/integrations`), with their own sidebar in place of the app's
  - Members list with roles; owners can remove members.
  - Still missing: renaming the workspace, changing roles, leaving a workspace.
- [x] Invite people with a link (`/invite/<token>`)
  - Owners create and revoke links, which expire after 7 days. A link works for a new account or an existing one.
  - Still missing: inviting by email, single-use links.
- [x] Switch between workspaces from the sidebar's workspace menu
- [x] Admin settings (`/admin/sign-in`, `/admin/single-sign-on`, `/admin/integrations`, `/admin/people`), for administrators of the installation, with their own sidebar
  - Turn open sign-up and password sign-in on or off, set up single sign-on providers, and choose administrators.
  - Still missing: removing accounts, seeing all workspaces, email (SMTP) settings.
- [x] Single sign-on buttons on the sign-in and sign-up pages
  - Checked in the browser up to the redirect to a provider; the full round trip is covered by API tests against a stand-in provider, not yet tried with a real one.
- [x] API tokens, in account settings
  - Create and revoke personal tokens for scripts, and for MCP clients that cannot sign in through the browser. Still missing: expiry dates, read-only tokens.
- [x] Connect an app page (`/oauth/authorize`) and a list of connected apps in account settings
  - Where an MCP client sends you to approve it, choosing the workspace. Apps can be disconnected from account settings.

## Across the app

- [x] Loading, empty and error states for data that comes from the server — **REQUIRED** for the required pages above
  - Covered: sidebar teams, team issues list, issue page, create issue, sign in and sign up.
  - To see the error states, stop the API with `docker compose stop api` and reload; start it again to recover.
- [x] Real relative times for issues and notifications
- [ ] File uploads (attachments currently record only a name and size)
- [ ] Keyboard shortcuts

## Backend (`apps/api`)

- [x] Accounts: sign up (creates a workspace), sign in, sign out, cookie sessions
- [x] Teams: list, create, join
- [x] Issues: list, read, create, update, with a timeline entry for status, assignee and label changes
- [x] Comments and one-level replies on issues
- [x] Markdown in descriptions, comments and what agents say, without HTML or remote pictures
- [x] Members list; labels and projects can be listed and created
- [x] Database migrations, applied when the API starts; demo seed script
- [x] Docker Compose services for the API and Postgres, in development and production
- [x] Helm chart (`charts/sprout`) — linted, schema-checked and installed whole on a local kind cluster, with and without agents, but never on a real cluster
- [x] GitHub Actions workflow that builds and publishes the images to ghcr.io
- [x] CI workflow: typecheck, lint and API tests on every push and pull request
- [x] Upgrades without manual steps: migrations are additive, locked against running twice, and CI upgrades a database built by the previous version
  - Still missing: version tags and release notes; the check compares against the previous commit, not the last release.
- [ ] Multi-architecture images (only linux/amd64 is built)
- [x] API tests (`pnpm test`), run against a separate test database
- [ ] Tests for the web app
- [x] Notifications for assignments, comments, replies and status changes
- [ ] Notifications for mentions; email or push delivery; per-person settings for issue notifications
- [~] Connections to GitHub, GitLab and Forgejo, with a token or by signing in ([docs/integrations.md](docs/integrations.md))
  - Still missing: other providers.
- [~] Pull requests: synced by polling and webhooks, linked to issues, and acted on with each person's own account
  - Reading was checked against github.com. Acting, webhooks, GitLab and Forgejo are tested against stand-in servers, not yet for real; GitLab actions are off by default for that reason.
  - Each API instance reads at most four connections at once and one thing at a time for each; several instances do not share that limit.
- [~] Agents that work on issues ([docs/agents-design.md](docs/agents-design.md))
  - Database tables, and endpoints for owners to turn agents on and exclude repositories. Off by default.
  - The runner (`apps/runner`) with its Docker backend, and signing in to Claude Code from the account settings. That was tested with stand-ins and refused codes, not yet with a real account.
  - A Kubernetes backend for the runner, and values for it in the Helm chart, off by default. Tested in a local cluster with stand-ins.
  - Fetching a repository and working on an issue in containers, with a queue, limits, stopping and going on after restarts. Tested with the real git and Claude Code, but only with a stand-in for Anthropic's API.
  - Publishing what an agent did as draft pull requests: checks, push, recovery, and settling a push of which nobody knows how it ended. Only for public repositories on github.com, and [not tried with the real GitHub](docs/agents-publishing.md#the-provider-trial).
  - Several repositories in one run: the agent downloads those it needs, and a run that has opened a private one publishes nothing to public ones unless an owner allows it. Not yet tried in real containers.
  - Screens: starting an agent from an issue, following and stopping its run, its log for people who can read the code, warnings about unprotected branches, workspace settings, and news in the inbox.
  - Sending an agent back to a pull request it opened, with the open comments and failing checks. It adds commits to the same branch. If someone else pushes there while it works, it cannot publish any more until *sync* exists.
  - Commenting on the issue it works on, reading new comments there and moving it between Todo and In progress ([how](docs/agents-design.md#working-with-the-issue)). A comment does not make a finished agent go on: that takes a person.
  - Can be [installed on Kubernetes](docs/agents-kubernetes.md) with the Helm chart. Tried on a local cluster with the real images, except for a dummy in place of Claude Code.
  - [Reviewing a pull request](docs/agents-reviews.md), when someone asks or automatically after a run. It only comments. Not tried with the real GitHub.
  - Still missing: that trial, and a supported way to install it with Compose.
- [x] Sub-issues, one level deep ([docs/api.md](docs/api.md#sub-issues))
- [ ] Issue relations: blocked by / blocking, related issues (the API returns these empty)
- [x] Deleting issues
- [ ] Renaming and deleting labels and projects; removing teams
- [ ] File uploads for attachments (only the file name and size are stored)
- [x] Workspace invites, member roles (owner and member), removing members, and switching workspaces
- [x] Account settings: change name, email and password; sign out other sessions
- [x] API tokens (`Authorization: Bearer`), accepted by every endpoint that takes a session
- [x] MCP server at `/api/mcp` with tools for issues, comments and notifications — see [docs/mcp.md](docs/mcp.md)
  - Tools for creating teams, labels and projects, for updating projects, and for deleting issues.
  - Still missing: tools for renaming or deleting labels and projects and removing teams, which need API endpoints first (see above).
- [x] OAuth sign-in for MCP clients: discovery, dynamic client registration, PKCE, refresh tokens
  - Works with Claude Code and the MCP SDK's client. Not yet tried with other clients.
  - Still missing: Client ID Metadata Documents (the newer alternative to registration).
- [x] Administrators and installation-wide settings (sign-up, password sign-in)
- [x] Single sign-on with OpenID Connect: discovery, PKCE, account linking by verified email, account creation
  - Still missing: mapping provider groups to workspaces and roles, signing out at the provider, SAML.
- [~] Encrypting stored secrets with a key from the environment, which can be changed ([docs/deployment.md](docs/deployment.md#encryption-key))
  - Used for connections and single sign-on client secrets. Still missing: removing the unencrypted copy of the latter, which has to wait for the release after this one.
- [x] An account removed from its only workspace can sign in again by creating a workspace or following an invite link
- [x] Rate limiting for sign-in, sign-up, password checks and app registration (counted in memory, per API instance)
- [ ] Sign-in hardening: email verification, password reset
- [ ] Live updates: a change made in one browser only shows in another after a reload
- [ ] Pagination for the issues list

## Why those were the minimum before backend work

The backend's first job is a working loop: sign in, see a team's issues, open one, change it, create one. The **REQUIRED** items are the screens that loop needs, and building them first pins down the shape of the data and endpoints before any are written:

1. **Sign in and sign up** decide the account, workspace and membership model everything else hangs off.
2. **Team issues list, issue page and create issue** are the core read, update and create paths for the main record.
3. **Real sidebar links** give those pages addresses, which fixes the URL scheme (for example how a team and an issue are identified).
4. **Loading, empty and error states** are needed the moment data stops being instant and local.

Everything else can be built against a backend that already exists. The inbox is the most finished page but is not on this list: notifications are derived from issue and pull request activity, so they depend on those records existing first. Pull requests need a git host integration and are better treated as a second phase.
