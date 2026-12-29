import { useProjects } from '@/lib/sync'
import type { Named } from '@/lib/types'

/** Tells of a project whether anyone on the internet can read it. */
export function useIsPublic() {
  const projects = useProjects() ?? []
  return (project: Named | null | undefined) => projects.some(({ id, publicSince }) => id === project?.id && publicSince !== null)
}
