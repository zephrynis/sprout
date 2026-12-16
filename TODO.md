# TODO

Status of every page and shared piece of UI in `apps/web`, and of the backend in `apps/api`.

Sign-in, teams and issues are saved in Postgres through the API. The inbox and pull request views still run on hard-coded placeholder data in the browser.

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
- [x] Profile menu in the sidebar footer
- [x] Sidebar navigation — **REQUIRED**
  - Every item is a real link with its own address. Pages that are not built yet show a "not built yet" placeholder.
  - Teams load from the API, with loading, empty and error states.
  - Still missing: an unread count on Inbox.
- [~] Page header
  - Every page has an app-wide bar holding only the sidebar toggle, above its own header. Decide whether pages own a single header.
- [x] Not-found page and a last-resort error screen
- [~] Root page (`/`) — redirects to the inbox for now; decide whether it should be a home page
- [ ] Command menu / global search
- [ ] Light theme and theme toggle (the app is dark-only)

## Inbox (`/inbox`)

- [x] Notification list with read/unread state and issue/PR state icons
- [x] Resizable list column
- [x] Actions menu: mark all as read, delete all read, delete all
- [x] Show-unread-only toggle and filter by notification type
- [x] Create issue button — opens the create-issue dialog
- [~] Pull request view
  - [x] Top bar: linked issue, title, line counts, actions menu, copy URL, delete notification
  - [x] Overview tab: description, activity timeline, comments with replies and attachments, details sidebar
  - [x] Guide tab: steps beside their diffs
  - [x] Diff tab: grouped file list, diffs, reviewed checkbox, per-file comments
  - "Mention in chat" does nothing; there is no chat yet.
  - "Open in GitHub" and "Copy URL" use made-up URLs.
  - Diffs are plain coloured text: no syntax highlighting, line numbers or line-level comments.
  - The linked issue in the top bar is not clickable.
- [~] Issue view
  - [x] Description, activity timeline, comments with replies and attachments
  - [x] Details sidebar: linked PRs, properties, labels, project, blocked by / blocking, related issues
  - [x] Editable title, description, status, priority, assignee, deadline, labels and project
  - Top bar shows only the issue key: no actions menu and no delete-notification button.
  - Edits made here change the inbox's own copy of the issue, not the one the issues list and issue page use.
  - Team, linked PRs, blockers and related issues are read-only.
  - Linked PRs and issues in the sidebar are not clickable.
- [ ] Small-screen layout has never been tested

## Issues

- [x] Team issues list (`/teams/<team>/issues`) — **REQUIRED**
  - Grouped by status, text filter, rows open the issue, "+" per group and a New issue button.
  - Still missing: filtering by status, priority, assignee or label; sorting options; changing properties from the list.
- [x] Issue page as a standalone route (`/issues/<key>`) — **REQUIRED**
  - Reuses the inbox issue view. Changes are saved through the API and appear in the list.
  - Status, assignee and label changes add an entry to the activity timeline.
  - Still missing: deleting an issue, moving it to another team, editing linked PRs, blockers and related issues.
- [x] Create issue dialog — **REQUIRED**
  - Opened from the inbox button and the issues list. Sets team, title, description, status, priority, assignee and labels, then opens the new issue.
  - Still missing: deadline and project fields.
- [ ] Workspace-wide Issues page (`Workspace → Issues`)
- [ ] Board view of issues
- [ ] Team Triage page

## Pull requests

- [ ] Pull request page as a standalone route
  - Reuse the inbox PR view. Needed once PRs are linked from issues and elsewhere.

## Projects

- [ ] Workspace Projects page (`Workspace → Projects`)
- [ ] Team Projects page
- [ ] Project page (overview and its issues)
- [ ] Create project dialog

## Docs

- [ ] Team Docs list
- [ ] Doc page (reading and editing)

## Teams

- [ ] Team Home page
- [ ] Team settings (name, icon, colour, members)
  - The create-team dialog only asks for a name; new teams get a default icon and colour.

## Accounts and settings

- [x] Sign in page (`/sign-in`) — **REQUIRED**
  - Signed-out visitors are sent here and returned to the page they wanted afterwards.
  - Still missing: forgot password, and sign-in with a provider.
- [x] Sign up / create workspace flow (`/sign-up`) — **REQUIRED**
  - Two steps: account, then workspace name. Still missing: email verification, and joining an existing workspace by invite.
- [x] Log out
- [ ] Account settings page
- [ ] Profile page
- [ ] Workspace settings page (menu item exists, does nothing)
- [ ] Invite members

## Across the app

- [x] Loading, empty and error states for data that comes from the server — **REQUIRED** for the required pages above
  - Covered: sidebar teams, team issues list, issue page, create issue, sign in and sign up.
  - To see the error states, stop the API with `docker compose stop api` and reload; start it again to recover.
- [ ] Real relative times (currently fixed strings such as "12m" and "1d")
- [ ] File uploads (attachments currently record only a name and size)
- [ ] Keyboard shortcuts

## Backend (`apps/api`)

- [x] Accounts: sign up (creates a workspace), sign in, sign out, cookie sessions
- [x] Teams: list, create, join
- [x] Issues: list, read, create, update, with a timeline entry for status, assignee and label changes
- [x] Comments and one-level replies on issues
- [x] Members, labels and projects as read-only lists
- [x] Database migrations, applied when the API starts; demo seed script
- [x] Docker Compose services for the API and Postgres, in development and production
- [x] Helm chart (`charts/sprout`) — linted and schema-checked, and its container settings tested locally, but never installed on a real cluster
- [x] GitHub Actions workflow that builds and publishes the images to ghcr.io (not run yet: nothing has been pushed)
- [ ] CI checks for typecheck, lint and tests; multi-architecture images (only linux/amd64 is built)
- [ ] Automated tests (the API was checked by hand with curl and through the UI)
- [ ] Inbox and notifications (the inbox still uses hard-coded data, separate from real issues)
- [ ] Pull requests and a git host integration
- [ ] Issue relations: linked pull requests, blocked by / blocking, related issues (the API returns these empty)
- [ ] Creating and editing labels and projects; removing teams and issues
- [ ] File uploads for attachments (only the file name and size are stored)
- [ ] Inviting people to a workspace; more than one workspace per account
- [ ] Sign-in hardening: rate limiting, email verification, password reset
- [ ] The web app still identifies people, labels and projects by name and looks up their ids before saving (`apps/web/src/lib/api/queries.ts`); two members with the same name would be confused. Move the UI to ids.
- [ ] Live updates: a change made in one browser only shows in another after a reload
- [ ] Pagination for the issues list

## Why those were the minimum before backend work

The backend's first job is a working loop: sign in, see a team's issues, open one, change it, create one. The **REQUIRED** items are the screens that loop needs, and building them first pins down the shape of the data and endpoints before any are written:

1. **Sign in and sign up** decide the account, workspace and membership model everything else hangs off.
2. **Team issues list, issue page and create issue** are the core read, update and create paths for the main record.
3. **Real sidebar links** give those pages addresses, which fixes the URL scheme (for example how a team and an issue are identified).
4. **Loading, empty and error states** are needed the moment data stops being instant and local.

Everything else can be built against a backend that already exists. The inbox is the most finished page but is not on this list: notifications are derived from issue and pull request activity, so they depend on those records existing first. Pull requests need a git host integration and are better treated as a second phase.
