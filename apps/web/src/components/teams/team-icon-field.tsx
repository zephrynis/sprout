import { Tick02Icon } from '@hugeicons/core-free-icons'
import * as Popover from '@radix-ui/react-popover'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { ImageButton } from '@/components/settings/image-button'
import { ErrorState } from '@/components/ui/error-state'
import { Field } from '@/components/ui/field'
import { Icon } from '@/components/ui/lib/icons'
import SegmentedControl from '@/components/ui/segmented-control/segmented-control'
import { SkeletonBlock } from '@/components/ui/skeleton-block'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group/toggle-group'
import type { Team, TeamChanges } from '@/lib/api/client'
import { TEAM_SYMBOLS, TeamIcon, teamIconKind } from './team-icon'

type TeamLook = Pick<Team, 'icon' | 'color'>

const COLORS = {
  Red: '#f87171',
  Orange: '#fb923c',
  Amber: '#fbbf24',
  Yellow: '#facc15',
  Lime: '#a3e635',
  Green: '#34d399',
  Cyan: '#22d3ee',
  Blue: '#60a5fa',
  Violet: '#a78bfa',
  Purple: '#c084fc',
  Pink: '#f472b6',
  Grey: '#a1a1aa',
}

/** A toggle group without its box, in columns of equal width that reach the edges of the popover's content. */
const GRID = 'grid! border-0! bg-transparent! p-0! *:min-w-0! *:p-0!'

/** Sharp at the sizes a team's icon is shown in, and small enough to be sent along with the team. */
const IMAGE_SIZE = 96

/** A team's icon as a button, which opens the choice of a symbol and its colour, an emoji, or an image of your own. */
export function TeamIconField({ team, onChange }: { team: TeamLook; onChange: (change: TeamChanges) => void }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="flex flex-col gap-1.5">
      <p className="text-sm font-medium">Icon</p>
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Trigger
          aria-label="Change icon"
          className="grid size-9 cursor-pointer place-items-center rounded-(--radius) border border-(--border-strong) bg-(--surface-raised) transition-colors hover:bg-muted data-[state=open]:bg-muted"
        >
          <TeamIcon team={team} />
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content
            aria-label="Icon"
            align="start"
            sideOffset={6}
            collisionPadding={12}
            className="z-60 max-h-(--radix-popover-content-available-height) w-88 max-w-(--radix-popover-content-available-width) origin-(--radix-popover-content-transform-origin) overflow-y-auto rounded-lg border border-(--overlay-border) bg-(--overlay) p-3 shadow-(--shadow-raised) transition starting:scale-98 starting:opacity-0 motion-reduce:transition-none"
          >
            <IconPicker team={team} onChange={onChange} onDone={() => setOpen(false)} />
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    </div>
  )
}

function IconPicker({
  team,
  onChange,
  onDone,
}: {
  team: TeamLook
  onChange: (change: TeamChanges) => void
  onDone: () => void
}) {
  const [kind, setKind] = useState<string>(teamIconKind(team.icon))
  function choose(icon: string) {
    onChange({ icon })
    onDone()
  }
  return (
    <div className="flex flex-col gap-3">
      <SegmentedControl
        label="Kind of icon"
        fullWidth
        value={kind}
        onValueChange={setKind}
        options={[
          { value: 'symbol', label: 'Symbol' },
          { value: 'emoji', label: 'Emoji' },
          { value: 'image', label: 'Image' },
        ]}
      />
      {kind === 'symbol' && <SymbolPicker team={team} onChange={onChange} />}
      {kind === 'emoji' && <EmojiPicker value={team.icon} onChange={choose} />}
      {kind === 'image' && <ImagePicker onChange={choose} />}
    </div>
  )
}

function SymbolPicker({ team, onChange }: { team: TeamLook; onChange: (change: TeamChanges) => void }) {
  const isChosen = teamIconKind(team.icon) === 'symbol'
  return (
    <>
      <ToggleGroup label="Symbol" value={team.icon} onValueChange={(icon) => onChange({ icon })} className={`${GRID} grid-cols-7`}>
        {TEAM_SYMBOLS.map((icon) => (
          <ToggleGroupItem key={icon} value={icon} label={icon[0].toUpperCase() + icon.slice(1)}>
            <TeamIcon team={{ icon, color: isChosen && icon !== team.icon ? 'currentColor' : team.color }} />
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      <ToggleGroup label="Colour" value={team.color} onValueChange={(color) => onChange({ color })} className={`${GRID} grid-cols-6`}>
        {Object.entries(COLORS).map(([label, color]) => (
          <ToggleGroupItem key={color} value={color} label={label}>
            <span className="grid size-5 place-items-center rounded-full text-black" style={{ background: color }}>
              {color === team.color && <Icon icon={Tick02Icon} size={16} />}
            </span>
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    </>
  )
}

function EmojiPicker({ value, onChange }: { value: string; onChange: (emoji: string) => void }) {
  const [search, setSearch] = useState('')
  const emojis = useQuery({
    queryKey: ['emojis'],
    queryFn: async () =>
      Object.entries((await import('emojilib')).default).map(([emoji, keywords]) => ({
        emoji,
        name: keywords[0].replaceAll('_', ' '),
        text: keywords.join(' ').replaceAll('_', ' ').toLowerCase(),
      })),
    staleTime: Infinity,
  })

  if (emojis.isError) return <ErrorState title="Emoji could not be loaded" onRetry={() => emojis.refetch()} />
  if (!emojis.data) return <SkeletonBlock label="Loading emoji" className="h-61" />
  const found = emojis.data.filter(({ text }) => text.includes(search.trim().toLowerCase()))
  return (
    <>
      <Field
        label="Search emoji"
        hideLabel
        placeholder="Search emoji"
        value={search}
        onChange={(event) => setSearch(event.target.value)}
        autoComplete="off"
      />
      {found.length === 0 ? (
        <p className="text-sm text-muted-foreground">No emoji found.</p>
      ) : (
        <ToggleGroup
          label="Emoji"
          value={value}
          onValueChange={onChange}
          className={`${GRID} -mb-3 h-52 grid-cols-[repeat(auto-fill,minmax(var(--tg-h),1fr))] content-start overflow-y-auto pb-3!`}
        >
          {found.map(({ emoji, name }) => (
            <ToggleGroupItem key={emoji} value={emoji} label={name}>
              <span className="font-emoji text-lg/none">{emoji}</span>
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      )}
    </>
  )
}

function ImagePicker({ onChange }: { onChange: (image: string) => void }) {
  const [unreadable, setUnreadable] = useState(false)
  return (
    <>
      <ImageButton
        label="Choose an image"
        size={IMAGE_SIZE}
        className="h-9"
        onImage={(image) => {
          setUnreadable(!image)
          if (image) onChange(image)
        }}
      >
        Upload image
      </ImageButton>
      {unreadable && (
        <p role="alert" className="text-sm text-destructive">
          That file could not be read as an image. Try a PNG or JPEG.
        </p>
      )}
    </>
  )
}
