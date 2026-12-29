import { useNavigate } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import { useViewer } from '@/lib/session'
import { useIssue } from '@/lib/sync'
import { useIsBeingCreated } from './new-issues'
import { type Opened, betterAddress, follow } from './opened-issue'

export function useOpenedIssue(address: string): Opened {
  const viewer = useViewer()
  const found = useIssue(address)?.id
  const [before, setBefore] = useState<Opened | null>(null)
  const opened = follow(before, viewer, address, found)
  if (opened !== before) setBefore(opened)
  return opened
}

/** An issue that was opened by its id gets its key as its address, once that is known. */
export function useKeyAsAddress(opened: Opened, path: string) {
  const navigate = useNavigate()
  const better = betterAddress(opened, path, useIssue(opened.id ?? '')?.key, useIsBeingCreated(opened.id))
  useEffect(() => {
    if (better) void navigate({ to: '/issues/$issueKey', params: { issueKey: better }, replace: true, resetScroll: false })
  }, [better, navigate])
}
