import { createFileRoute, redirect } from '@tanstack/react-router'

export const Route = createFileRoute('/_app/teams/$teamKey/')({
  beforeLoad: ({ params }) => {
    throw redirect({ to: '/teams/$teamKey/issues', params })
  },
})
