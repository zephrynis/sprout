import { IconCalendarFilled, IconFolderFilled, IconTagFilled, IconUserFilled } from '@tabler/icons-react'
import { useQuery } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { PersonAvatar } from '@/components/inbox/detail-parts'
import { ISSUE_STATUS } from '@/components/inbox/subject-state'
import { TeamIcon } from '@/components/team-icon'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { labelsQuery, membersQuery, projectsQuery, teamsQuery } from '@/lib/api/queries'
import type { IssuePriority, IssueStatus } from '@/lib/inbox-data'
import { formatDeadline } from '@/lib/reference-data'
import { cn } from '@/lib/utils'
import { PRIORITY, PRIORITY_ORDER, STATUS_ORDER } from './issue-meta'

/**
 * How a picker's button looks:
 * - `row`: a borderless full-width row, for the properties list in an issue's sidebar.
 * - `chip`: a small outlined button, for the row of properties in the create-issue dialog.
 */
export type PickerVariant = 'row' | 'chip'

const TRIGGER: Record<PickerVariant, string> = {
  row: '-mx-2 flex h-7 min-w-0 items-center gap-2 rounded-md px-2 text-left outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring aria-expanded:bg-accent/60',
  chip: 'flex h-7 min-w-0 items-center gap-1.5 rounded-md border px-2 text-xs outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring aria-expanded:bg-accent/60',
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

function OptionPicker({
  label,
  options,
  value,
  onChange,
  variant = 'row',
  children,
}: PickerProps<string> & {
  /** Names the property, as the menu heading and for screen readers. */
  label: string
  options: Option[]
  /** What the button shows for the current value. */
  children: ReactNode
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

export function AssigneePicker(props: PickerProps<string | null>) {
  const members = (useQuery(membersQuery).data ?? []).map((member) => member.name)
  // Keep the current assignee shown as selected even if they are not in the list (yet).
  const people = props.value && !members.includes(props.value) ? [props.value, ...members] : members
  return (
    <OptionPicker
      {...props}
      label="Assignee"
      value={props.value ?? NONE}
      onChange={(value) => props.onChange(value === NONE ? null : value)}
      options={[
        { value: NONE, label: 'Unassigned', icon: <IconUserFilled className="text-muted-foreground" /> },
        ...people.map((name) => ({
          value: name,
          label: name,
          icon: <PersonAvatar name={name} className="size-4" />,
        })),
      ]}
    >
      {props.value ? (
        <>
          <PersonAvatar name={props.value} className="size-4" />
          <span className="truncate">{props.value}</span>
        </>
      ) : (
        <>
          <IconUserFilled className="text-muted-foreground" />
          <span className="text-muted-foreground">Unassigned</span>
        </>
      )}
    </OptionPicker>
  )
}

export function ProjectPicker(props: PickerProps<string | null>) {
  const names = (useQuery(projectsQuery).data ?? []).map((project) => project.name)
  const projects = props.value && !names.includes(props.value) ? [props.value, ...names] : names
  return (
    <OptionPicker
      {...props}
      label="Project"
      value={props.value ?? NONE}
      onChange={(value) => props.onChange(value === NONE ? null : value)}
      options={[
        { value: NONE, label: 'No project' },
        ...projects.map((name) => ({
          value: name,
          label: name,
          icon: <IconFolderFilled className="text-muted-foreground" />,
        })),
      ]}
    >
      <IconFolderFilled className="text-muted-foreground" />
      {props.value ? (
        <span className="truncate">{props.value}</span>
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

export function LabelsPicker({ value, onChange, variant = 'row' }: PickerProps<string[]>) {
  const known = (useQuery(labelsQuery).data ?? []).map((label) => label.name)
  const labels = [...new Set([...known, ...value])]
  return (
    <DropdownMenu>
      <DropdownMenuTrigger aria-label="Labels" className={cn(TRIGGER[variant], ICON)}>
        <IconTagFilled className="text-muted-foreground" />
        {value.length > 0 ? (
          <span className="truncate">{value.join(', ')}</span>
        ) : (
          <span className="text-muted-foreground">{variant === 'row' ? 'No labels' : 'Labels'}</span>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-48">
        <DropdownMenuLabel>Labels</DropdownMenuLabel>
        {labels.map((label) => (
          <DropdownMenuCheckboxItem
            key={label}
            checked={value.includes(label)}
            onCheckedChange={(checked) =>
              onChange(checked ? [...value, label] : value.filter((other) => other !== label))
            }
            // Keep the menu open so several labels can be toggled in one go.
            onSelect={(event) => event.preventDefault()}
          >
            {label}
          </DropdownMenuCheckboxItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** A native date field styled as a sidebar row. Clearing the field removes the deadline. */
export function DeadlinePicker({ value, onChange }: PickerProps<string | null>) {
  return (
    <label className={cn(TRIGGER.row, ICON, 'relative cursor-pointer focus-within:ring-2 focus-within:ring-ring')}>
      <IconCalendarFilled className="text-muted-foreground" />
      {value ? formatDeadline(value) : <span className="text-muted-foreground">No deadline</span>}
      {/* Invisible but covering the row, so a click anywhere opens the browser's date picker. */}
      <input
        type="date"
        aria-label="Deadline"
        value={value ?? ''}
        onChange={(event) => onChange(event.target.value || null)}
        onClick={(event) => event.currentTarget.showPicker?.()}
        className="absolute inset-0 cursor-pointer opacity-0"
      />
    </label>
  )
}
