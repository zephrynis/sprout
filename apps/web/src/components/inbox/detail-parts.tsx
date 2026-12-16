import { IconFileFilled } from '@tabler/icons-react'
import type { ReactNode } from 'react'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { initials, type Attachment } from '@/lib/inbox-data'
import { cn } from '@/lib/utils'

/** Small labelled value shown in the row of properties under a title. */
export function Chip({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <span
      className={cn(
        'inline-flex h-6 items-center gap-1.5 rounded-md border px-2 text-xs whitespace-nowrap [&_svg]:size-3.5 [&_svg]:shrink-0',
        className,
      )}
    >
      {children}
    </span>
  )
}

function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/** A file's name and size. `children` is for a trailing control, such as a remove button. */
export function AttachmentChip({
  attachment,
  children,
}: {
  attachment: Attachment
  children?: ReactNode
}) {
  return (
    <Chip className="h-7 max-w-60 bg-background">
      <IconFileFilled className="text-muted-foreground" />
      <span className="truncate">{attachment.name}</span>
      <span className="shrink-0 text-muted-foreground">{formatSize(attachment.size)}</span>
      {children}
    </Chip>
  )
}

export function AttachmentList({ attachments }: { attachments: Attachment[] | undefined }) {
  if (!attachments?.length) return null
  return (
    <ul aria-label="Attachments" className="flex flex-wrap gap-1.5">
      {attachments.map((attachment, index) => (
        <li key={`${attachment.name}-${index}`}>
          <AttachmentChip attachment={attachment} />
        </li>
      ))}
    </ul>
  )
}

export function PersonAvatar({
  name,
  src,
  className,
}: {
  name: string
  /** Their profile picture; initials are shown when it is missing or fails to load. */
  src?: string | null
  className?: string
}) {
  return (
    <Avatar className={cn('size-5', className)}>
      {src && <AvatarImage src={src} alt="" />}
      <AvatarFallback className="text-[9px]">{initials(name)}</AvatarFallback>
    </Avatar>
  )
}

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <h3 className="text-xs font-medium text-muted-foreground">{title}</h3>
      {children}
    </section>
  )
}

/** A titled group in the details sidebar beside an issue or pull request. */
export function SidebarSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-xs font-medium text-muted-foreground">{title}</h3>
      {children}
    </section>
  )
}
