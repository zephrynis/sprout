import { createFileRoute, redirect } from '@tanstack/react-router'

// There is no home page yet, so the root address opens the inbox.
export const Route = createFileRoute('/_app/')({
  beforeLoad: () => {
    throw redirect({ to: '/inbox' })
  },
})
