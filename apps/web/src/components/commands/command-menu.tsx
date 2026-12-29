import {
  ArrowUpRight01Icon,
  CheckmarkSquare02Icon,
  Copy01Icon,
  Folder01Icon,
  InboxIcon,
  KeyboardIcon,
  Link01Icon,
  PlusSignIcon,
  Settings02Icon,
  SidebarLeftIcon,
  Task01Icon,
  UserCircleIcon,
  UserIcon,
} from '@hugeicons/core-free-icons'
import * as Dialog from '@radix-ui/react-dialog'
import * as Popover from '@radix-ui/react-popover'
import { useNavigate } from '@tanstack/react-router'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { nameOfIssues, useChangeIssues } from '@/components/issues/change-issues'
import { ISSUE_FIELDS, type IssueField, useIssueFields } from '@/components/issues/issue-fields'
import { StatusGlyph } from '@/components/issues/issue-meta'
import { newIssues } from '@/components/issues/new-issues'
import { copyIssueKeys, copyIssueLinks } from '@/components/issues/use-issue-shortcuts'
import { TeamIcon } from '@/components/teams/team-icon'
import { Icon } from '@/components/ui/lib/icons'
import { OptionList, focusOptionSearch } from '@/components/ui/option-list'
import { type MenuOption, OptionPopover, anchorAt } from '@/components/ui/option-menu'
import { SHORTCUTS, type ShortcutId, runShortcut } from '@/lib/shortcuts'
import { useStore } from '@/lib/store'
import { useIssues, useProjects, useTeams } from '@/lib/sync'
import type { Issue } from '@/lib/types'
import styles from './command-menu.module.css'
import { type Anchor, commands } from './commands'

const APP_COMMANDS: [ShortcutId, typeof PlusSignIcon][] = [
  ['create', PlusSignIcon],
  ['goInbox', InboxIcon],
  ['goMine', UserCircleIcon],
  ['goIssues', Task01Icon],
  ['goProjects', Folder01Icon],
  ['goSettings', Settings02Icon],
  ['sidebar', SidebarLeftIcon],
  ['help', KeyboardIcon],
]

/** The values all of the issues have, and those that only some have. */
function valuesIn(issues: Issue[], valuesOf: (issue: Issue) => string[]) {
  const all = issues.map(valuesOf)
  const values = [...new Set(all.flat())]
  const isShared = (value: string) => all.every((own) => own.includes(value))
  return { checked: values.filter(isShared), mixed: values.filter((value) => !isShared(value)) }
}

function Commands({ initialIssues, initialField, isMenu, close }: { initialIssues: Issue[]; initialField?: IssueField; isMenu: boolean; close: () => void }) {
  const navigate = useNavigate()
  const fields = useIssueFields([...new Set(initialIssues.map(({ teamId }) => teamId))])
  const { change, assignToMe } = useChangeIssues()
  const teams = useTeams() ?? []
  const projects = useProjects() ?? []
  const allIssues = useIssues() ?? []
  const [field, setField] = useState(initialField)
  // As they are now: labels are ticked one after the other, and someone else may be changing them as well.
  const known = new Map(allIssues.map((issue) => [issue.id, issue]))
  const issues = initialIssues.flatMap(({ id }) => known.get(id) ?? [])
  const target = nameOfIssues(issues)

  // Each step is a list of its own, and the focus was in the one before.
  const root = useRef<HTMLDivElement>(null)
  const focusedField = useRef(field)
  useLayoutEffect(() => {
    if (focusedField.current === field) return
    focusedField.current = field
    focusOptionSearch(root.current!)
  }, [field])

  function set(changed: IssueField, value: string) {
    const { valuesOf, patch, name, isMulti } = fields[changed]
    const isOn = !valuesIn(issues, valuesOf).checked.includes(value)
    if (!isMulti) close()
    if (!isMulti && !isOn) return
    const changes = issues
      .filter((issue) => valuesOf(issue).includes(value) !== isOn)
      .map((issue) => ({ issue, patch: patch(issue, value, isOn) }))
    change(changes, `${name} of ${nameOfIssues(changes.map(({ issue }) => issue))}`)
  }

  if (field) {
    const { valuesOf, options, numbersFrom, isMulti } = fields[field]
    const { label } = SHORTCUTS[field]
    return (
      <div ref={root} tabIndex={-1} className={styles.step}>
        {!isMenu && <span className={styles.target}>{target}</span>}
        <OptionList
          key={field}
          label={label}
          shortcut={field}
          options={options}
          {...valuesIn(issues, valuesOf)}
          numbersFrom={numbersFrom}
          isMulti={isMulti}
          isLarge={!isMenu}
          onPick={(value) => set(field, value)}
          onBack={initialField ? undefined : () => setField(undefined)}
        />
      </div>
    )
  }

  const go = (to: string) => () => void navigate({ to })
  const actions = new Map<string, () => void>()
  const options: MenuOption[] = []
  function add(option: MenuOption, run: () => void) {
    options.push(option)
    actions.set(option.value, run)
  }

  if (issues.length > 0) {
    const group = isMenu ? undefined : target
    if (isMenu && issues.length === 1) {
      add({ value: 'open', label: 'Open', icon: <Icon icon={ArrowUpRight01Icon} />, shortcut: 'open' }, () => runShortcut('open'))
    }
    if (isMenu) add({ value: 'select', label: 'Select', icon: <Icon icon={CheckmarkSquare02Icon} />, shortcut: 'select' }, () => runShortcut('select'))
    for (const one of ISSUE_FIELDS) {
      const { icon } = fields[one]
      add({ value: one, label: `${SHORTCUTS[one].label}…`, icon, shortcut: one, group }, () => setField(one))
    }
    for (const [id, icon, run] of [
      ['assignToMe', UserIcon, () => assignToMe(issues)],
      ['copyKey', Copy01Icon, () => copyIssueKeys(issues)],
      ['copyLink', Link01Icon, () => copyIssueLinks(issues)],
    ] as const) {
      add({ value: id, label: SHORTCUTS[id].label, icon: <Icon icon={icon} />, shortcut: id, group }, run)
    }
    for (const one of ISSUE_FIELDS) {
      for (const option of fields[one].options) {
        const label = `${SHORTCUTS[one].label} › ${option.label}`
        add({ value: `${one}:${option.value}`, label, icon: option.icon, group, isHidden: true }, () => set(one, option.value))
      }
    }
  }
  if (!isMenu) {
    for (const [id, icon] of APP_COMMANDS) {
      const { label, group } = SHORTCUTS[id]
      add({ value: id, label, icon: <Icon icon={icon} />, shortcut: id, group: group === 'Go to' ? group : 'Actions' }, () => runShortcut(id))
    }
    for (const team of teams) {
      add({ value: `open-team:${team.id}`, label: team.name, icon: <TeamIcon team={team} />, group: 'Teams', keywords: `team ${team.key}` }, go(`/teams/${team.key}/issues`))
    }
    for (const project of projects) {
      add({ value: `open-project:${project.id}`, label: project.name, icon: <Icon icon={Folder01Icon} />, group: 'Projects', keywords: 'project', isHidden: true }, go(`/projects/${project.id}`))
    }
    for (const issue of allIssues) {
      add(
        { value: `open-issue:${issue.id}`, prefix: issue.key, label: issue.title, icon: <StatusGlyph status={issue.status} />, group: 'Issues', isHidden: true },
        go(`/issues/${newIssues.addressOf(issue)}`),
      )
    }
  }

  return (
    <div ref={root} tabIndex={-1} className={styles.step}>
      <OptionList
        label="Commands"
        placeholder={isMenu ? 'Filter…' : 'Search, or type a command…'}
        options={options}
        isLarge={!isMenu}
        onPick={(value) => {
          const isPage = ISSUE_FIELDS.some((one) => one === value)
          // What runs may open something of its own, and that should not find this in its way.
          if (!isPage) close()
          actions.get(value)?.()
        }}
      />
    </div>
  )
}

const rectOf = (anchor: Anchor) => (anchor instanceof Element ? anchor.getBoundingClientRect() : new DOMRect(anchor.x, anchor.y))

/** Everything that can be done from the keyboard: over the page, or beside the issue it is for. Opened through `commands`. */
export function CommandMenu() {
  const open = useStore(commands, (value) => value)
  // Stays on the page while it fades out.
  const [shown, setShown] = useState(open)
  // Sets apart one opening from the next, which can come while the last is still fading out.
  const [opening, setOpening] = useState(0)
  if (open && open !== shown) {
    setShown(open)
    setOpening(opening + 1)
  }
  const returnTo = useRef<Element | null>(null)
  const anchor = useMemo(() => ({ current: anchorAt(rectOf(shown?.anchor ?? { x: 0, y: 0 })) }), [shown])
  if (!shown) return null

  const close = () => commands.set(null)
  const props = {
    onOpenAutoFocus: (event: Event) => {
      event.preventDefault()
      returnTo.current = document.activeElement
      focusOptionSearch(event.currentTarget as HTMLElement)
    },
    onCloseAutoFocus: (event: Event) => {
      event.preventDefault()
      // What was picked may have opened something of its own, which has the focus now.
      if (document.querySelector('[role="dialog"]:not([data-state="closed"])')) return
      // What was picked may have moved the issue out from under the highlight, which is then on another row.
      const row = document.querySelector<HTMLElement>('[data-active="keyboard"]')
      const next = !row || row.contains(returnTo.current) ? returnTo.current : row.querySelector('a')
      if (next instanceof HTMLElement) next.focus({ preventScroll: true })
      row?.scrollIntoView({ block: 'nearest' })
    },
  }
  const content = <Commands initialIssues={shown.issues} initialField={shown.field} isMenu={Boolean(shown.anchor)} close={close} />

  if (shown.anchor) {
    return (
      <Popover.Root key={opening} modal open={open !== null} onOpenChange={(next) => !next && close()}>
        <Popover.Anchor virtualRef={anchor} />
        <OptionPopover {...props} align="start" aria-label="Commands" data-instant={shown.byKeyboard || undefined}>
          {content}
        </OptionPopover>
      </Popover.Root>
    )
  }
  return (
    <Dialog.Root key={opening} open={open !== null} onOpenChange={(next) => !next && close()}>
      <Dialog.Portal>
        <Dialog.Overlay className={styles.overlay} />
        <Dialog.Content
          {...props}
          aria-describedby={undefined}
          className={styles.palette}
          onKeyDown={(event) => {
            if (event.key !== 'k' || !(event.metaKey || event.ctrlKey)) return
            event.preventDefault()
            close()
          }}
        >
          <Dialog.Title className={styles.title}>Commands</Dialog.Title>
          {content}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
