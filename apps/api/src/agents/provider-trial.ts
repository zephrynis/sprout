/**
 * Whether agents may publish at a code host at all. Pushing rests on things that GitHub's documentation
 * does not promise and that only a trial with the real service can show. They are listed in
 * docs/agents-publishing.md, under "The provider trial".
 *
 * Until a host is in this list, no token is made and nothing is sent. This is a list in the code and
 * not a setting, so that nobody can turn publishing on without the trial: adding a host is a change
 * that is reviewed together with the results.
 */
export const provenHosts: readonly string[] = []

/** `proven` is another list only in tests, which have a stand-in for the host. */
export const isProven = (baseUrl: string, proven: readonly string[] = provenHosts) => proven.includes(new URL(baseUrl).origin)

export const notProven = 'Publishing is not available yet: it has not been tried with this code host.'
