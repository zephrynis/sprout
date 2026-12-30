# Guides to pull requests

The **Guide** page of a pull request has a model lead you through the change: a short summary, then the changes in the order that makes them easiest to understand, with links into the diff. It helps you read. It is not a review and never an approval.

## Setting it up

1. The API needs an [encryption key](deployment.md#encryption-key).
2. An owner opens **Workspace settings → AI** and connects a model. Sprout tries it out before saving.

| Provider | What it needs |
| --- | --- |
| Anthropic | An API key |
| OpenAI, or an endpoint that works like it | Its address up to `/chat/completions`, the name of a model, and a key if it wants one |

A stored key only goes to the server it was entered for. To change to an endpoint that needs none, leave the key empty. To stop sending one to the same server, tick **Remove the stored key**. Neither deletes a guide.

The model has to take long texts, up to about 50,000 tokens. Some local servers cut off what is too long without saying so, and the guide is then about a part of the changes only.

For a model on your own network, tick **Allow a private network address**. Only an owner who is also an administrator of the installation can, because the address could otherwise be used to look around in that network.

A personal Claude or ChatGPT subscription cannot be used. Those may only serve what their owner does, and a guide is for everyone.

## When one is written, and who pays

- **When someone opens the page**, and not before. It is written on the server and goes on if they leave. It then stays for everyone.
- **The workspace pays**, whoever opens the page. Everyone who can read the pull request in Sprout can read its guide.
- **There is one guide per pull request**, about one commit. After a push the old one stays, marked as outdated, until someone opens the page again or presses **Write a new one**. If the changes are the same, such as after another commit message, nothing is sent again.
- **At most 50 in 24 hours** for the whole workspace at first. Owners can change that. Attempts that failed count too, and connecting again does not start a new count. This limits how often a model is asked and not what it costs, so also set a budget at the provider.
- **A failure is shown** and is only tried again when someone presses the button, or once there are other changes. A guide that was there before stays. An attempt can take 4 minutes. One that was cut off, such as by a restart, shows as interrupted after 5.
- API tokens and [MCP](mcp.md) can never have a guide written. With an API token, one that is there can be read.

## What is sent

The name of the repository, the title, the description, the names of the branches and files, and the changes. No comments, no linked issues, and no code around the changes.

- **Private repositories are off** until an owner allows them. Sprout asks the code host whether a repository is private right before it sends anything. Changing the provider or the server takes the permission back.
- **Repositories that [agents](agents-design.md) are kept out of** get no guides either, and those they had are hidden.
- **What looks like a token or a key** is taken out first. That is a safety net and no guarantee.
- **Large changes:** up to 130,000 characters of changes are sent, counting the names of their files, and up to 30,000 of one file. Implementation goes first, then tests, configuration and documentation. Generated files are only named, like those that do not fit. That list ends after 300 files or 20,000 characters. The page lists the files that the model did not see in full, and those that the guide does not mention.

Removing the connection deletes the key and every guide in the workspace. What was sent before stays with the provider, under its terms.

## What is not trusted

Anyone who can open a pull request can write instructions for the model into it.

- What they wrote is sent between marks with a random name, apart from the instructions, with the word that nothing in there is one. **That helps, but a pull request can still talk a model into a misleading guide.** The page says so.
- The model has no tools. All that it can do is answer.
- The answer has to have a fixed form, or it is not saved. Only files that the pull request changes are linked. Nothing else in a guide can be clicked, pictures are not loaded, and HTML is left out.
- What a provider answers when something goes wrong is never shown, because it can repeat what was sent.

A guide describes code, so it is only shown as long as the code host still lets the workspace read the changes. Unlike code, it is stored in the database, as it was written.

## Not tried for real

The tests use a stand-in for the code host and for both kinds of provider. How good, how fast and how expensive guides are with a real model is still to be seen.

## For development

`apps/api/src/ai` has all of it: `model.ts` asks a model, `guide-text.ts` makes the question and reads the answer, and `guides.ts` decides when. An attempt is counted and saved under a lock on the workspace's connection before the model is asked, so two people who open a page together ask once.
