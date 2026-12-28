import { Share08Icon } from '@hugeicons/core-free-icons'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { CopyField } from '@/components/settings/copy-field'
import { Toggle } from '@/components/settings/toggle'
import { Button } from '@/components/ui/button/button'
import { Dialog, DialogContent } from '@/components/ui/dialog/dialog'
import { Icon } from '@/components/ui/lib/icons'
import { ApiError, type Project } from '@/lib/api/client'
import { authConfigQuery, useSetProjectPublic } from '@/lib/api/queries'
import { useSession } from '@/lib/session'
import styles from './share-project.module.css'

/** Lets owners publish the project, where the installation allows that, and everyone else pass on its link once it is public. */
export function ShareProject({ project }: { project: Project }) {
  const [open, setOpen] = useState(false)
  const isOwner = useSession()?.role === 'owner'
  const isAllowed = useQuery(authConfigQuery).data?.allowPublicProjects
  const canPublish = isOwner && isAllowed
  const setPublic = useSetProjectPublic(project.id)
  if (!canPublish && !project.publicSince) return null

  return (
    <>
      <Button size="sm" variant="secondary" className={styles.button} aria-label="Share" onClick={() => setOpen(true)}>
        <Icon icon={Share08Icon} size={16} />
        <span className={styles.buttonText}>Share</span>
      </Button>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next)
          if (!next) setPublic.reset()
        }}
      >
        <DialogContent
          title={`Share ${project.name}`}
          description={
            canPublish
              ? 'Let anyone on the internet read this project, without an account.'
              : 'Anyone on the internet can read this project, without an account. Only owners can change that.'
          }
          className={styles.dialog}
        >
          <div className={styles.content}>
            {canPublish && (
              <Toggle
                label="Anyone with the link can read this project"
                description="They cannot change anything. Search engines are asked not to list it."
                checked={project.publicSince !== null}
                disabled={setPublic.isPending}
                onChange={(isPublic) => setPublic.mutate(isPublic)}
              />
            )}
            {project.publicSince && <CopyField label="Public link" value={`${window.location.origin}/public/${project.id}`} />}
            {setPublic.isError && (
              <p role="alert" className={styles.error}>
                {setPublic.error instanceof ApiError && setPublic.error.status === 403
                  ? setPublic.error.message
                  : 'That could not be saved. Try again.'}
              </p>
            )}
            <div className={styles.scope}>
              <h3>What they can read</h3>
              <ul>
                <li>The workspace's name, and this project's description, dates, lead and teams</li>
                <li>Every issue in it, with assignees, comments, history, names of attached files and linked pull requests</li>
                <li>Whatever is added or changed later, by anyone in the workspace or an app they connected</li>
              </ul>
              <p>People are shown by name, without their email address. Pull requests are left out if they are in a private repository, or were opened by someone outside the workspace and not merged.</p>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}
