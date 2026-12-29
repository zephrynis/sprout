# Admin settings

Admin settings apply to a whole Sprout installation, across every workspace. They are separate from workspace settings, which each workspace's owners manage.

Open them from the profile menu (bottom left) → **Admin settings**. Only administrators see the link. The pages below are listed in the sidebar there.

## Who is an administrator

- The first account created on a new installation is an administrator.
- When upgrading an installation that already has accounts, the account that signed up first becomes one.
- Administrators can make other people administrators on the **People** page. Nobody can remove their own administrator access, so there is always at least one.

Being an administrator does not give access to workspaces you are not a member of.

## Sign-in and sign-up

| Setting | When off |
| --- | --- |
| Allow anyone to sign up | New people, and people removed from their only workspace, can only join through an invite link to a workspace |
| Allow signing in with a password | People must use single sign-on. Needs at least one provider set up first |

Administrators can always sign in with their password, even when password sign-in is off, so a misconfigured provider cannot lock everyone out. On the sign-in page, choose **Administrator? Sign in with a password**.

## Public projects

**Allow public projects** is off by default. While it is on, an owner of a workspace can use **Share** on a project's page to let anyone on the internet read it at `/public/<project id>`, without an account. Once it is public, every member finds the link there.

- Readers see the workspace's name, the project, and all of its issues with assignees, comments, history, names of attached files and linked pull requests. Later changes and new issues are public too, whoever makes them.
- Email addresses and pull requests from private repositories are not shown.
- Anyone can open a pull request that mentions an issue, so one is only shown if someone in the workspace opened it, it was merged, or it was linked by hand. Sprout knows its members' accounts at a code host once they have [connected](pull-requests.md) them.
- Readers cannot change anything. Each address can make 300 requests a minute.
- Pages ask search engines not to list them. That is a request, not a lock: whoever has the link can pass it on.
- Moving an existing issue into a public project asks for confirmation, and cannot be done with an API token or a connected app. Creating one there can.

Turning the setting off makes every public project private at once. Turning it on again does not bring them back: owners have to share them anew.

## Single sign-on (OpenID Connect)

Sprout can sign people in through any identity provider that supports OpenID Connect with discovery, such as Keycloak, Authentik, Authelia, Okta, Microsoft Entra ID or Google.

1. At your provider, create a client (also called an application) for Sprout. Choose the *authorization code* flow with a client secret (a "confidential" or "web" client).
2. In Sprout, open **Admin settings → Single sign-on → Add provider** and enter:
   - **Name**: shown on the sign-in button, as "Continue with *name*".
   - **Issuer**: the provider's issuer address. Sprout reads `<issuer>/.well-known/openid-configuration` from it. It must match the issuer the provider reports exactly.
   - **Client ID** and **Client secret** from step 1.
   - **Scopes**: `openid email profile` unless your provider needs something else.
3. Sprout then shows a **Redirect URI**. Add it to the client's allowed redirect URIs at the provider. It looks like `https://sprout.example.com/api/auth/oidc/<name>/callback`.
4. Use **Test** to check Sprout can reach the provider, then try signing in from a private browser window.

How people are matched to accounts:

- Someone who has signed in through the provider before is recognised by the provider's ID for them, even if their email changes.
- Otherwise, if a Sprout account with the same email exists, it is linked, but only when the provider says it has **verified** that email. This stops someone registering another person's address at the provider to get into their account.
- Otherwise a new account is created, unless **Create accounts for new people** is off for the provider. The new person gets their own workspace, or joins the workspace of the invite link they followed. With sign-ups closed, they need an invite link. The same goes for someone whose account was removed from its only workspace.

Accounts created this way have no password. The person can set one under **Account settings**.

### Linking and unlinking

People can link a provider to the account they are signed in to, or unlink it, under **Account settings → Connected accounts**. Linking this way does not need matching emails. The only way someone can sign in cannot be unlinked. Unlinking is not permanent: signing in with the provider again links it again if its verified email matches the account.

### Things to know

- Set `PUBLIC_URL` (see [Deployment](deployment.md)) when a proxy in front of Sprout terminates TLS, so the redirect URI Sprout shows and sends uses `https`.
- The issuer must use `https` in production.
- The client secret is never shown again in the interface. Set an [encryption key](deployment.md#encryption-key) to have it encrypted in the database. This release also still keeps an unencrypted copy there, so protect database backups accordingly.
- Removing a provider unlinks everyone's identity at it. Their accounts and data stay, and they are re-linked by verified email if the provider is added again.
- Signing out of Sprout does not sign the person out of the provider.
- There is no mapping from provider groups to workspaces or roles yet.

## Integrations

Choose which outside services people and workspaces can connect to: GitHub, GitLab and Forgejo. See [Integrations](integrations.md) for setting each one up. **Edit** also has a switch for whether people may change [pull requests](pull-requests.md) there from Sprout.

- Only administrators can add a service or enter a server's address.
- The page shows how many connections each service has, but not whose they are.
- Removing a service removes every connection to it. Turning it off keeps them, unused.
- It also shows whether an [encryption key](deployment.md#encryption-key) is set, and when a previous key can be removed.

## Updates

When there is a new release of Sprout, administrators see a banner above every page, in every workspace, with a link to the release notes. It goes away once the installation is updated. **Dismiss** hides it in that browser until the next release. Nothing is installed by itself: see [Upgrading](deployment.md#upgrading).

- The API asks GitHub (`api.github.com`) about once a day for the latest [release](https://github.com/zephrynis/sprout/releases). It sends nothing about your installation, though GitHub sees its address, as with any request. Prereleases do not count.
- The published images of a release know their version, so the banner only shows for newer ones. Other images, such as `main` and those built from source, do not. The banner then shows for a release that comes out after their first check, until it is dismissed.
- Turn off **Check for new releases** to stop asking, for example where the API cannot reach the internet. That hides the banner too.
