/**
 * Whether anything at the code host keeps an agent's code from being merged without a person. Sprout
 * only warns: see docs/agents-design.md, section 5. Whatever cannot be read is `unknown`, never fine.
 */
import { ProviderError } from '../connections/client.ts'
import type { Protection } from '../connections/code-host.ts'
import { useConnection } from '../connections/credentials.ts'
import { ApiError } from '../http.ts'
import type { RepositoryRow } from '../pulls/repositories.ts'

/** How many repositories are asked about at once. */
const AT_ONCE = 8

export function unknownIfRefused(error: unknown): Protection {
  if (error instanceof ProviderError || error instanceof ApiError) return 'unknown'
  throw error
}

/** Read with the workspace's connection, so that it does not depend on who looks. */
export async function protectionOf(repository: RepositoryRow, branch: string | null): Promise<Protection> {
  if (!branch) return 'unknown'
  return useConnection(
    repository.connectionId,
    async (client, { provider }) => (await provider.code?.agents?.protection(client, repository, branch)) ?? 'unknown',
    { answers: true },
  ).catch(unknownIfRefused)
}

export async function protectionOfAll(rows: RepositoryRow[]) {
  const found: Record<string, Protection> = {}
  for (let at = 0; at < rows.length; at += AT_ONCE) {
    await Promise.all(rows.slice(at, at + AT_ONCE).map(async (row) => (found[row.id] = await protectionOf(row, row.defaultBranch))))
  }
  return found
}
