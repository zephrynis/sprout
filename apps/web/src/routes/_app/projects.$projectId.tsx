import { createFileRoute, redirect } from '@tanstack/react-router'
import { ProjectPage } from '@/components/projects/project-page'

/** Arc UI trial: a project now opens in the Arc project screen (/arc/projects/$projectId). */
export const Route = createFileRoute('/_app/projects/$projectId')({
  beforeLoad: ({ params }) => {
    throw redirect({ to: '/arc/projects/$projectId', params: { projectId: params.projectId }, replace: true })
  },
  component: ProjectRoute,
})

function ProjectRoute() {
  const { projectId } = Route.useParams()
  return <ProjectPage projectId={projectId} />
}
