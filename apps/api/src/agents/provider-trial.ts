/**
 * The code hosts where agents may publish at all. For any other, no token is made and nothing is sent.
 *
 * Pushing rests on things that only a trial with the real service can show. **For github.com nobody has made
 * that trial:** the owner of Sprout decided on 24 December 2026 to go without it. What therefore rests on
 * GitHub's documentation alone is listed in docs/agents-publishing.md, under "The provider trial". Two
 * things make up for it: every answer that the trial would have looked at is checked each time and anything
 * unexpected is a refusal, and agents publish only to public repositories (see `whyNotThere`).
 *
 * This is a list in the code and not a setting, so that adding a host is a change that is reviewed.
 */
export const provenHosts: readonly string[] = ['https://github.com']

/** `proven` is another list only in tests, which have a stand-in for the host. */
export const isProven = (baseUrl: string, proven: readonly string[] = provenHosts) => proven.includes(new URL(baseUrl).origin)

export const notProven = 'Agents cannot publish to this code host yet. So far they can on github.com only.'
