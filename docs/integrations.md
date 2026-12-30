# Integrations

Sprout can connect to GitHub, GitLab and Forgejo (including Codeberg), to show and act on [pull requests](pull-requests.md). A workspace's connection only ever reads. Your own can also act, as you, if you want it to.

There are two steps. An **administrator** adds a service, and then **people and workspaces** connect to it.

| Where | Who | For |
| --- | --- | --- |
| **Admin settings → Integrations** | Administrators | Adding a service or a server's address, and setting up sign-in |
| **Account settings → Connected accounts** | Everyone | Your own accounts. Only you can see and use them, in all your workspaces |
| **Workspace settings → Integrations** | Workspace owners; members can look, but not guests | Connections everyone in the workspace shares |

The model that writes [guides to pull requests](guides.md) is connected under **Workspace settings → AI**.

## Before you start

- Set an [encryption key](deployment.md#encryption-key). Without one, integrations are off.
- Set `PUBLIC_URL` to the address people open Sprout at (see [Deployment](deployment.md)). Without it, only access tokens can be used.

Access tokens need no other setup: once the service is added, people can paste one. Signing in needs the steps below.

## GitHub

Sprout uses a GitHub App, which you create from Sprout.

1. In **Admin settings → Integrations**, choose **Add service** and **GitHub**. Keep the address `https://github.com`, or enter your Enterprise Server's.
2. Choose who owns the app: leave the organisation empty for your own account, or enter an organisation you administer. Tick **More than one GitHub account or organisation will use this** unless only the owner will install it.
3. **Continue to GitHub**, choose a name, and confirm. You return to Sprout with everything filled in.

People can then sign in from their connected accounts. To connect a workspace, an owner chooses **Connect**, signs in to GitHub, installs the app on an account if it is not there yet, and picks repositories. Only repositories that owner can open are offered, and Sprout reads only the chosen ones.

The app asks to read checks, commit statuses, issues and metadata, and to read and write contents, pull requests and Actions. Writing is only ever done with a person's own sign-in; see [Pull requests](pull-requests.md#changing-an-existing-github-app), which also says how to change an app made by an older version.

GitHub tells Sprout about changes to pull requests, and when the app is uninstalled or suspended, if it can reach `PUBLIC_URL` over https from the internet. The app is created without a webhook otherwise, and Sprout looks for changes every few minutes instead. To get a webhook later, create the app again.

**With a token instead:** create a [fine-grained token](https://github.com/settings/personal-access-tokens/new), choose the repositories, and give it these repository permissions, all read-only: **Metadata**, **Contents**, **Pull requests** and **Commit statuses**. An organisation may have to approve it. GitHub does not offer the checks permission for these tokens, so the results of GitHub Actions show as not known.

For your own account, to act from Sprout, give **Contents**, **Pull requests** and **Actions** *read and write* instead.

## GitLab

**With a token:** create a [personal access token](https://gitlab.com/-/user_settings/personal_access_tokens) with the `read_api` scope (the same path on your own server). For a workspace, a project or group access token is best, because it does not belong to a person; on gitlab.com those need a paid plan. For your own account, to act from Sprout, it needs the `api` scope instead. GitLab tokens expire, so Sprout shows the date and warns two weeks before.

**To let people sign in:**

1. Add the service in Sprout. It shows a **Redirect URI**.
2. In GitLab, on your [applications page](https://gitlab.com/-/user_settings/applications), add an application with that redirect URI, **Confidential** ticked and the `read_api` and `api` scopes. People are only asked for `api` if they choose to act from Sprout. A group or the whole server can own it instead.
3. Enter its application ID and secret in Sprout.

## Forgejo and Codeberg

**With a token (recommended):** under **Settings → Applications**, create one with `read:repository`, `read:issue` and `read:user`. For your own account, to act from Sprout, use `write:repository` and `write:issue` instead of the first two. A token limited to specific repositories cannot include `read:user`. It still works, but Sprout cannot show whose it is, so it cannot act with it, and lists only its private repositories.

**To let people sign in:** create an OAuth2 application under **Settings → Applications**, with the redirect URI Sprout shows and **Confidential client** ticked, and enter its details in Sprout. Forgejo cannot limit what a sign-in may do: it gives Sprout **full access to the person's account**, including administration for administrators. Sprout says so before anyone signs in.

## A server on your own network

By default Sprout refuses private network addresses and plain http, so that an address cannot be used to reach things only the server can. For your own server, turn on **Allow a private network address** for that service. It applies to that service alone. Link-local addresses, which include cloud metadata services, are always refused.

The address cannot change while there are connections to it, because their tokens would go to the new server. Add the new server separately. If nobody has connected yet, it can change, and any sign-in or setup that was under way has to be started again.

## Status

| Shown as | Meaning |
| --- | --- |
| Connected | It worked the last time it was used or checked |
| Not responding | The service could not be reached, or answered with an error. It recovers by itself |
| Needs reconnecting | The service refused the credentials: a token expired or was revoked, or the app was uninstalled |

Sprout checks every connection about once a day, and renews sign-ins before they run out. Reconnecting has to be to the same account.

Disconnecting deletes the credentials from Sprout, and with a workspace's connection everything Sprout kept about the pull requests shown through it. For GitHub and GitLab sign-ins, Sprout also asks the service to cancel them. It leaves pasted tokens alone, since they may be in use elsewhere, and an installed GitHub App stays installed. Sprout links to where you can remove access by hand.
