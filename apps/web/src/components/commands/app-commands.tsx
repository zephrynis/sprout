import { useRouter } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import { nameOfIssues, publicMove, useChangeIssues } from '@/components/issues/change-issues'
import { CreateIssueDialog } from '@/components/issues/create-issue-dialog'
import { MoveToPublicDialog } from '@/components/issues/move-to-public-dialog'
import { useSession } from '@/lib/session'
import { useShortcut, useShortcuts } from '@/lib/shortcuts'
import { useStore } from '@/lib/store'
import { CommandMenu } from './command-menu'
import { commands } from './commands'
import { ShortcutsDialog } from './shortcuts-dialog'

const GLOBAL = { isGlobal: true }

/** What works on every page: going places, the command menu, a new issue, undo, and the list of shortcuts. */
export function AppCommands() {
  const router = useRouter()
  const { navigate } = router
  const myId = useSession()?.user.id
  const { undo, confirmPublicMove } = useChangeIssues()
  const moving = useStore(publicMove, (value) => value)
  const [dialog, setDialog] = useState<'create' | 'help' | null>(null)
  const goTo = (to: string) => () => void navigate({ to })

  // Nearly everything leads to an issue, so that the first one should not have to wait for the page's code.
  useEffect(() => {
    router.loadRouteChunk(router.routesById['/_app/issues/$issueKey'])?.catch(() => {})
  }, [router])

  useShortcuts()
  useShortcut('commands', () => commands.set({ issues: [] }), GLOBAL)
  useShortcut('create', () => setDialog('create'), GLOBAL)
  useShortcut('help', () => setDialog('help'), GLOBAL)
  useShortcut('undo', undo, GLOBAL)
  useShortcut('goInbox', goTo('/inbox'), GLOBAL)
  useShortcut('goMine', () => void navigate({ to: '/issues', search: { assignee: myId } }), GLOBAL)
  useShortcut('goIssues', goTo('/issues'), GLOBAL)
  useShortcut('goProjects', goTo('/projects'), GLOBAL)
  useShortcut('goPulls', goTo('/pull-requests'), GLOBAL)
  useShortcut('goSettings', goTo('/settings'), GLOBAL)

  return (
    <>
      <CommandMenu />
      <CreateIssueDialog open={dialog === 'create'} onOpenChange={(open) => setDialog(open ? 'create' : null)} />
      <ShortcutsDialog open={dialog === 'help'} onOpenChange={(open) => setDialog(open ? 'help' : null)} />
      <MoveToPublicDialog
        what={nameOfIssues(moving?.exposing.map(({ issue }) => issue) ?? [])}
        projects={moving && [...new Set(moving.exposing.map(({ patch }) => patch.project?.name ?? ''))]}
        onCancel={() => publicMove.set(null)}
        onConfirm={confirmPublicMove}
      />
    </>
  )
}

