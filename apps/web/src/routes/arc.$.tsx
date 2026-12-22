import { createFileRoute, redirect } from '@tanstack/react-router'

/** Old trial bookmarks enter the normal sign-in guard at their canonical address. */
export const Route = createFileRoute('/arc/$')({
  beforeLoad: ({ location }) => {
    const path = location.pathname.slice('/arc'.length)
    if (!/^\/(?:inbox|(?:issues|projects)(?:\/[^/]+)?)\/?$/.test(path)) {
      throw redirect({ to: '/inbox', replace: true })
    }
    throw redirect({ href: location.href.slice('/arc'.length), replace: true })
  },
})
