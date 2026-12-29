# Reviews by agents

An agent can review a pull request, by a person or by another agent. It is a separate run that only reads. What it finds is posted as an ordinary review at the code host, so it shows in the timeline and the diff like any other. Built for SPR-74, on top of [the design for agents](agents-design.md).

## Using it

- **Ask an agent to review** is beside the reviewers of an open pull request, wherever agents may use the repository. You need to be able to read the repository, and to have connected Claude Code or Codex and your code host account.
- **You choose the agent and its model in the dialog**, so Codex can review what Claude wrote, or the other way round.
- **Review agents' drafts automatically** in the workspace's agent settings has another agent review each draft of a run once that run has finished. It is off by default. It uses the agent, the model and the accounts of that run, so the dialog that starts one says so, and starting agrees to it. If the setting changes while someone reads that, they have to look again. **Only drafts of runs whose starter was told are reviewed**, and only if the setting is still on when the run ends. Runs that were started before it was turned on, and agents that are sent back to a pull request, get no automatic review. If a run opened drafts in several repositories, each is reviewed in its own.
- It ends with a verdict, *No issues found* or *Changes needed*, and its findings on the lines they are about. Those that are about no changed line are in the text of the review.
- It is about one commit: the latest one when the review begins. After another push it is *Out of date*. Nothing starts a new one by itself.
- One agent at a time reviews a pull request. A review counts as a run: it waits in the same queue, has the same limits, can be stopped, and has a page with its log.

Agents can only review on GitHub so far, and only in repositories connected through its app.

## What it can and cannot do

| | |
| --- | --- |
| **Posting** | One review that only comments, on one pull request. `ReviewActor` in `apps/api/src/connections/actor.ts` sends nothing else, whoever asks. It never approves, never asks for changes in the way that blocks a merge, and never merges |
| **Whose name** | That of the person who asked, because Sprout never acts at a code host as itself. The text says that an agent wrote it. Sprout marks it by the id the host gave it, since anyone can copy the text |
| **The branch** | No access. The run has no permission to push, gets no way to publish, and `actForRun` turns it down |
| **The code** | Read only. Claude Code gets the tools Read, Glob and Grep and never hears of the command server. Codex has no tools of its own: its command server then only offers reading a file, finding files and searching, and has no command to run. So nothing from the repository runs. That also means that it cannot run the tests |
| **The writing agent** | A review shares nothing with the run that wrote the code: another container, another conversation. It is the same agent and model unless you choose another |

## What is not trusted

The title, the description, the changes and all files are written by others, and can hold instructions for whoever reviews.

- They are sent between marks with a random name, with the word that nothing in there is an instruction. That helps, but is no guarantee: **a pull request can talk an agent into finding nothing.** So a review is only ever a comment, and *No issues found* is no approval.
- The agent cannot send anything anywhere but to the maker of its model, Anthropic or OpenAI, and in its answer. That goes back to the pull request that the code is from.
- It has only the one repository that its pull request is in, whatever others the run that wrote it had opened.
- Linked issues and earlier comments are not sent, because a review can be public and an issue here is not. It is not offered to read or write comments on an issue either.
- Its answer has to have a fixed form, or nothing is posted. Before posting, what looks like a token is hidden, pictures and embedded HTML are made inert, so that no address can carry code away, nobody is mentioned, and suggestions that could be taken over with one press become plain code.

The changes are part of what is sent, up to 130,000 characters. Files that do not fit are named, and the agent can read them. The text is kept only while the review goes on. The log is kept for 30 days, like that of any run. What looks like a token or a key is hidden in it. The runner does that before it cuts a long message into several entries, and the API does it again.

## Posting exactly once

`review-run.ts` saves that it is about to post, then posts. If no answer comes, the next look searches the pull request for the review, by a mark in its text and the account it is from. If it is there, all is well. If not, the run fails and says that it may still arrive. It is never sent twice. Stopping it changes none of that: if it was already on its way, Sprout first finds out whether it arrived, and then the run is *done* and not *stopped*. If GitHub cannot be asked for 15 minutes, the run fails and says that nobody knows. If GitHub does not take the comments on the lines, everything is posted in the text instead.

## Good to know

- **GitHub takes any review as an answer.** If you were asked to review and have an agent do it, GitHub no longer lists you as waiting. The dialog says so. Sprout does not list you as having reviewed because of it.
- An administrator who turns off changing pull requests from Sprout turns this off, too.
- What was posted is listed under *Done from Sprout*.

## Not tried for real

The API is tested against a stand-in for GitHub and a pretend agent. The real Claude Code and the real Codex were run with these tools against stand-ins for the APIs of Anthropic and OpenAI. Still to be seen with the real services: fetching the commit of a pull request from a fork, posting on a commit that is no longer the latest, and how good the reviews are.

## Later

A choice of agent for automatic reviews, and handing the findings back to the agent that wrote the code.
