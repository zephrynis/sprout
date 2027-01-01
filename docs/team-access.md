# Private teams and guests

A design. Until now, joining a team said nothing about access: everyone in a workspace could work with every team. This adds two ways to limit that.

- **Private teams**: only the people in the team can see it, or anything in it. Nobody can join by themselves.
- **Guests**: a role in the workspace, next to owner and member. A guest sees only the teams they were added to, private or not.

## The rule

A person sees a team if

1. they are in it, or
2. it is not private and they are not a guest.

There is no other way, **also not for owners**. An owner who is not in a private team does not learn that it exists.

The rule is written down once, in `apps/api/src/access.ts`, as a condition in SQL. It is always asked in the statement that reads or changes something, never remembered from the start of a request. An issue belongs to the team it was made in for good, and its key begins with the team's, so anything that only knows a key (a timeline entry, a run) can be checked too.

What someone cannot see **does not seem to exist**: a 404, or the same 400 as for an id that was never there. It is not counted either.

## Who can do what

| | Owner | Member | Guest |
|---|---|---|---|
| Work with issues and comments in teams they see | yes | yes | yes |
| Join a team that is not private | yes | yes | no |
| Create teams, projects and labels, and change teams and projects | yes | yes | no |
| Add people to a team they see, and take them out | yes | yes | only themselves out |
| Make a team private, or not private any more | if in it | if in it | no |
| Repositories, pull request pages and agents | yes | yes | no |
| Invite people, and choose who is a guest | yes | no | no |

- **A private team always has someone who can manage it.** Its last person who is not a guest cannot leave. If an owner removes that person from the workspace, or makes them a guest, the owner takes their place in the team, also if the team becomes private at that very moment. That is the only way an owner gets into a private team uninvited.
- **Making a private team visible** to the workspace takes a browser session, not an API token. If it has issues in a public project, those would be on the internet from then on, so it has to be confirmed, as moving an issue into one has to be.
- **An invite for guests** names their teams. They get those that the inviter can still see when the invite is used. An invite never changes the role of someone who is already in the workspace.

## Every way in

| Way | What holds |
|---|---|
| **Issues** | Reading, changing, deleting, commenting and attachments all find the issue through one lookup that takes the person (`isIssue`). An issue can only be assigned to someone who sees its team. |
| **Pictures, videos and files in texts** | A file can be opened by whoever sees the issue it was uploaded to, or any description or comment that shows it. Whoever copies a picture from a private team into a text elsewhere shows it to the readers of that text. |
| **Sub-issues** | A parent in a hidden team is left out, and so are hidden sub-issues and their counts. Such a parent cannot be replaced or removed by someone who does not see it. They are told that there is one, but not which. |
| **Relations** | An issue only shows relations to issues that the person sees, and says nothing of others. Setting or removing one takes seeing both issues. |
| **Search and lists** | Search works on the web app's copy of the workspace, which only holds what its person sees (see [sync.md](sync.md)). Lists in the API are filtered in the query. |
| **Projects of several teams** | A project is visible to whoever sees one of its teams. One with no teams is for everyone except guests. Hidden teams are not named, their issues are not listed or counted, and someone who replaces a project's teams keeps the hidden ones without being told. Putting an issue in a project adds the issue's team to it, with two exceptions, so that nobody hides or shows a project by accident: a private team is not added to a project with no teams, and no team is added to one whose teams are all private. People who see such an issue but not its project see it without one. They cannot move it to another project or take it out: they are told that it is in one, but not which. |
| **Notifications** | Only people who see the issue get any. The inbox checks again when it is read, because access can end later. Mentions only reach those who see the issue. |
| **Activity history** | Entries that name a parent or a related issue in a hidden team are left out. |
| **Linked pull requests** | An issue shows its pull requests (title, state and address) to everyone who sees the issue, guests too, who are sent to the code host for the rest. A pull request does not show links to hidden issues, and they cannot be linked or unlinked. |
| **API, MCP and tokens** | A token acts as its person, with the role and teams they have at that moment. MCP calls the same API, and what it does with agents beside that goes by the same rules. |
| **Agent runs and reviews** | A run is visible to those who see its issue's team, also once the issue is deleted. If its starter stops seeing the team, or becomes a guest, the run is ended, and its requests about the issue are refused at once. Reviews belong to a pull request and are visible to everyone except guests. The same holds for connected apps that may start agents: they show and start only what their person could, a preview is checked again when it is used, and an app of a guest gets nothing. |
| **Public sharing** | The public page never shows a private team, its issues, or how many there are. A project whose teams are all private cannot be shared, and one that was stops being shared for good: showing a team again or giving the project another one does not bring it back. An owner has to share it anew. |
| **The copy in browsers** | The same rules in `sync/entities.ts`. When someone's access changes, their copy is thrown away and read anew. If their role changed, so is their session, which says what the page offers them. |

## What stays visible, on purpose

- **Names of people, labels and statuses** belong to the whole workspace. An owner who deletes a label also takes it off issues they cannot see, and the count they are shown leaves those out. Guests see everyone's name and picture, because issues carry them, but nobody's email address except their own.
- **Pull requests follow repositories, not teams.** A pull request for an issue of a private team can have its key and title in its own title or branch. Whoever can see the repository in Sprout can read that, as they can at the code host.
- **A pull request can close an issue its author cannot see** if the team has turned that on. It says nothing to them.
- **Unique names.** Creating a team or project with a name or ID that is taken says so, even if the other one is hidden.
- **Some ids.** A row in a browser's copy can hold the random id of a project that the person cannot see. It leads nowhere.
- **Past access.** What someone has read, was sent to, or has in a browser that is offline stays with them.

## Upgrading

Nothing changes until someone makes a team private or invites a guest: every team begins as not private. A server that still runs the version before knows neither rule, so all servers have to be on the new version before either is used, and going back to the version before shows everything to everyone in the workspace again.

## Not part of this

Access to single issues or projects, groups of people, moving issues between teams, and a log of who was given access when.
