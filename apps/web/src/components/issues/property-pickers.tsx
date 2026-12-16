import {
  IconCalendarFilled,
  IconFolderFilled,
  IconPlus,
  IconTagFilled,
  IconUserFilled,
  IconUsersGroup,
} from '@tabler/icons-react'
import { useQuery } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'
import { PersonAvatar } from '@/components/inbox/detail-parts'
import { ISSUE_STATUS } from '@/components/inbox/subject-state'
import { TeamIcon } from '@/components/team-icon'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { ApiError } from '@/lib/api/client'
import {
  labelsQuery,
  membersQuery,
  projectsQuery,
  teamsQuery,
  useCreateLabel,
  useCreateProject,
} from '@/lib/api/queries'
import type { IssuePriority, IssueStatus, Named } from '@/lib/inbox-data'
import { formatDeadline } from '@/lib/reference-data'
import { cn } from '@/lib/utils'
import { PRIORITY, PRIORITY_ORDER, STATUS_ORDER } from './issue-meta'

/**
 * How a picker's button looks:
 * - `row`: a borderless full-width row, for the properties list in an issue's sidebar.
 * - `chip`: a small outlined button, for the row of properties in the create-issue dialog.
 * - `icon`: just the value's icon, for changing a property from a row in a list. Its label
 *   is still read out by screen readers.
 */
export type PickerVariant = 'row' | 'chip' | 'icon'

const TRIGGER: Record<PickerVariant, string> = {
  row: '-mx-2 flex h-7 min-w-0 items-center gap-2 rounded-md px-2 text-left outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring aria-expanded:bg-accent/60',
  chip: 'flex h-7 min-w-0 items-center gap-1.5 rounded-md border px-2 text-xs outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring aria-expanded:bg-accent/60',
  // `relative z-10` lifts it above a list row's full-row link, so it takes its own clicks.
  icon: 'relative z-10 flex size-6 shrink-0 items-center justify-center rounded-md outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring aria-expanded:bg-accent [&>span]:sr-only',
}

const ICON = '[&_svg]:size-4 [&_svg]:shrink-0'

/** Radio values must be strings, so "nothing selected" needs a stand-in. */
const NONE = '__none__'

interface PickerProps<T> {
  value: T
  onChange: (value: T) => void
  variant?: PickerVariant
}

interface Option {
  value: string
  label: string
  icon?: ReactNode
}

/** A small text field inside a menu for adding a new option. Enter creates it. */
function CreateInline({
  placeholder,
  pending,
  error,
  onCreate,
}: {
  placeholder: string
  pending: boolean
  error: Error | null
  onCreate: (name: string) => void
}) {
  const [name, setName] = useState('')
  const trimmed = name.trim()

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        if (!trimmed || pending) return
        onCreate(trimmed)
        setName('')
      }}
      className="flex flex-col gap-1 p-1"
    >
      <div className="flex items-center gap-1">
        <input
          value={name}
          onChange={(event) => setName(event.target.value)}
          // Without this, the menu treats typing as a search for an option and steals the keys.
          onKeyDown={(event) => event.key !== 'Escape' && event.stopPropagation()}
          placeholder={placeholder}
          aria-label={placeholder}
          className="h-7 min-w-0 flex-1 rounded-md border bg-transparent px-2 text-sm outline-none placeholder:text-muted-foreground focus:border-ring"
        />
        <Button type="submit" variant="ghost" size="icon-sm" aria-label="Add" disabled={!trimmed || pending}>
          <IconPlus />
        </Button>
      </div>
      {error && (
        <p role="alert" className="px-1 text-xs text-destructive">
          {error instanceof ApiError ? error.message : 'Could not add it. Try again.'}
        </p>
      )}
    </form>
  )
}

export function OptionPicker({
  label,
  options,
  value,
  onChange,
  variant = 'row',
  children,
  footer,
}: PickerProps<string> & {
  /** Names the property, as the menu heading and for screen readers. */
  label: string
  options: Option[]
  /** What the button shows for the current value. */
  children: ReactNode
  /** Extra content under the options, e.g. a field for adding a new one. */
  footer?: ReactNode
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger aria-label={label} className={cn(TRIGGER[variant], ICON)}>
        {children}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-48">
        <DropdownMenuLabel>{label}</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={value} onValueChange={onChange}>
          {options.map((option) => (
            <DropdownMenuRadioItem key={option.value} value={option.value}>
              {option.icon}
              {option.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        {footer && (
          <>
            <DropdownMenuSeparator />
            {footer}
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export function StatusPicker(props: PickerProps<IssueStatus>) {
  const current = ISSUE_STATUS[props.value]
  return (
    <OptionPicker
      {...props}
      label="Status"
      onChange={(value) => props.onChange(value as IssueStatus)}
      options={STATUS_ORDER.map((status) => {
        const meta = ISSUE_STATUS[status]
        return { value: status, label: meta.label, icon: <meta.icon className={meta.className} /> }
      })}
    >
      <current.icon className={current.className} />
      <span className="truncate">{current.label}</span>
    </OptionPicker>
  )
}

export function PriorityPicker(props: PickerProps<IssuePriority>) {
  const current = PRIORITY[props.value]
  return (
    <OptionPicker
      {...props}
      label="Priority"
      onChange={(value) => props.onChange(value as IssuePriority)}
      options={PRIORITY_ORDER.map((priority) => {
        const meta = PRIORITY[priority]
        return { value: priority, label: meta.label, icon: <meta.icon className={meta.className} /> }
      })}
    >
      <current.icon className={current.className} />
      <span className="truncate">{current.label}</span>
    </OptionPicker>
  )
}

/** Picks one of `items` (or nothing) and reports the whole `{ id, name }` object. */
function namedOptions(items: Named[], current: Named | null) {
  // Keep the current value shown as selected even if it is not in the list (yet).
  return current && !items.some((item) => item.id === current.id) ? [current, ...items] : items
}

export function AssigneePicker({
  label = 'Assignee',
  emptyLabel = 'Unassigned',
  ...props
}: PickerProps<Named | null> & {
  /** What the person is, when it is not an issue's assignee, e.g. "Lead". */
  label?: string
  /** What to show when nobody is chosen. */
  emptyLabel?: string
}) {
  const people = namedOptions(useQuery(membersQuery).data ?? [], props.value)
  return (
    <OptionPicker
      {...props}
      label={label}
      value={props.value?.id ?? NONE}
      onChange={(id) => props.onChange(people.find((person) => person.id === id) ?? null)}
      options={[
        { value: NONE, label: emptyLabel, icon: <IconUserFilled className="text-muted-foreground" /> },
        ...people.map((person) => ({
          value: person.id,
          label: person.name,
          icon: <PersonAvatar name={person.name} className="size-4" />,
        })),
      ]}
    >
      {props.value ? (
        <>
          <PersonAvatar name={props.value.name} className={props.variant === 'icon' ? 'size-5' : 'size-4'} />
          <span className="truncate">{props.value.name}</span>
        </>
      ) : (
        <>
          <IconUserFilled className="text-muted-foreground" />
          <span className="text-muted-foreground">{emptyLabel}</span>
        </>
      )}
    </OptionPicker>
  )
}

export function ProjectPicker(props: PickerProps<Named | null>) {
  const projects = namedOptions(useQuery(projectsQuery).data ?? [], props.value)
  const createProject = useCreateProject()
  return (
    <OptionPicker
      {...props}
      label="Project"
      value={props.value?.id ?? NONE}
      onChange={(id) => props.onChange(projects.find((project) => project.id === id) ?? null)}
      options={[
        { value: NONE, label: 'No project' },
        ...projects.map((project) => ({
          value: project.id,
          label: project.name,
          icon: <IconFolderFilled className="text-muted-foreground" />,
        })),
      ]}
      footer={
        <CreateInline
          placeholder="New project"
          pending={createProject.isPending}
          error={createProject.error}
          // A newly created project is selected straight away.
          onCreate={(name) => createProject.mutate({ name }, { onSuccess: props.onChange })}
        />
      }
    >
      <IconFolderFilled className="text-muted-foreground" />
      {props.value ? (
        <span className="truncate">{props.value.name}</span>
      ) : (
        <span className="text-muted-foreground">No project</span>
      )}
    </OptionPicker>
  )
}

/** Chooses among the teams the user belongs to. */
export function TeamPicker(props: PickerProps<string>) {
  const teams = (useQuery(teamsQuery).data ?? []).filter((team) => team.joined)
  const current = teams.find((team) => team.id === props.value)
  return (
    <OptionPicker
      {...props}
      label="Team"
      options={teams.map((team) => ({
        value: team.id,
        label: team.name,
        icon: <TeamIcon team={team} />,
      }))}
    >
      {current ? (
        <>
          <TeamIcon team={current} />
          <span className="truncate">{current.name}</span>
        </>
      ) : (
        <span className="text-muted-foreground">Team</span>
      )}
    </OptionPicker>
  )
}

/** Picks any number of the workspace's teams, by id. */
export function TeamsPicker({ value, onChange, variant = 'row' }: PickerProps<string[]>) {
  const teams = useQuery(teamsQuery).data ?? []
  const chosen = teams.filter((team) => value.includes(team.id))

  return (
    <DropdownMenu>
      <DropdownMenuTrigger aria-label="Teams" className={cn(TRIGGER[variant], ICON)}>
        {chosen.length === 1 ? (
          <TeamIcon team={chosen[0]} />
        ) : (
          <IconUsersGroup className="text-muted-foreground" />
        )}
        {chosen.length > 0 ? (
          <span className="truncate">{chosen.map((team) => team.name).join(', ')}</span>
        ) : (
          <span className="text-muted-foreground">No team</span>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-48">
        <DropdownMenuLabel>Teams</DropdownMenuLabel>
        {teams.map((team) => (
          <DropdownMenuCheckboxItem
            key={team.id}
            checked={value.includes(team.id)}
            onCheckedChange={(checked) =>
              onChange(checked ? [...value, team.id] : value.filter((id) => id !== team.id))
            }
            // Keep the menu open so several teams can be toggled in one go.
            onSelect={(event) => event.preventDefault()}
          >
            <TeamIcon team={team} />
            {team.name}
          </DropdownMenuCheckboxItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export function LabelsPicker({ value, onChange, variant = 'row' }: PickerProps<Named[]>) {
  const known = useQuery(labelsQuery).data ?? []
  // Labels on the issue that are missing from the list (yet) are still shown, ticked.
  const labels = [...known, ...value.filter((label) => !known.some((other) => other.id === label.id))]
  const createLabel = useCreateLabel()
  const selected = (label: Named) => value.some((other) => other.id === label.id)

  return (
    <DropdownMenu>
      <DropdownMenuTrigger aria-label="Labels" className={cn(TRIGGER[variant], ICON)}>
        <IconTagFilled className="text-muted-foreground" />
        {value.length > 0 ? (
          <span className="truncate">{value.map((label) => label.name).join(', ')}</span>
        ) : (
          <span className="text-muted-foreground">{variant === 'row' ? 'No labels' : 'Labels'}</span>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-48">
        <DropdownMenuLabel>Labels</DropdownMenuLabel>
        {labels.map((label) => (
          <DropdownMenuCheckboxItem
            key={label.id}
            checked={selected(label)}
            onCheckedChange={(checked) =>
              onChange(checked ? [...value, label] : value.filter((other) => other.id !== label.id))
            }
            // Keep the menu open so several labels can be toggled in one go.
            onSelect={(event) => event.preventDefault()}
          >
            {label.name}
          </DropdownMenuCheckboxItem>
        ))}
        <DropdownMenuSeparator />
        <CreateInline
          placeholder="New label"
          pending={createLabel.isPending}
          error={createLabel.error}
          // A newly created label is added to the issue straight away.
          onCreate={(name) =>
            createLabel.mutate(name, { onSuccess: (label) => onChange([...value, label]) })
          }
        />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** A native date field styled like the other pickers. Clearing the field removes the date. */
export function DatePicker({
  value,
  onChange,
  variant = 'row',
  label,
  emptyLabel,
}: PickerProps<string | null> & { label: string; emptyLabel: string }) {
  return (
    <label className={cn(TRIGGER[variant], ICON, 'relative cursor-pointer focus-within:ring-2 focus-within:ring-ring')}>
      <IconCalendarFilled className="text-muted-foreground" />
      {value ? formatDeadline(value) : <span className="text-muted-foreground">{emptyLabel}</span>}
      {/* Invisible but covering the button, so a click anywhere opens the browser's date picker. */}
      <input
        type="date"
        aria-label={label}
        value={value ?? ''}
        onChange={(event) => onChange(event.target.value || null)}
        onClick={(event) => event.currentTarget.showPicker?.()}
        className="absolute inset-0 cursor-pointer opacity-0"
      />
    </label>
  )
}

export function DeadlinePicker(props: PickerProps<string | null>) {
  return <DatePicker {...props} label="Deadline" emptyLabel="No deadline" />
}
