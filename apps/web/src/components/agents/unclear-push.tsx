import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import noteStyles from '@/components/connections/connections.module.css'
import { messageOf } from '@/components/settings/form-footer'
import { Button } from '@/components/ui/button/button'
import { type AgentRun, isActive, unclearPushQuery, useSettlePush } from '@/lib/api/agents'
import { useViewer } from '@/lib/session'
import styles from './runs.module.css'

/**
 * A push of which nobody knows how it ended. Until someone has said whether its branches are the run's,
 * the run publishes nothing more. Once it has ended it never does, and the answer is only for its record.
 * Either way it is about exactly the commits shown here.
 */
export function UnclearPush({ run }: { run: AgentRun }) {
  // Whoever was shown the box is who answers, whatever this browser is signed in as by then.
  const [viewer] = useState(useViewer())
  const query = useQuery(unclearPushQuery(run.id, viewer))
  const settle = useSettlePush(run.id)
  const [showsWhole, setShowsWhole] = useState(false)
  const canStillPush = isActive(run) && !run.isStopping
  const push = query.data
  const at = (words: string, commit: string) => (
    <>
      {words} <code>{showsWhole ? commit : commit.slice(0, 7)}</code>.
    </>
  )
  const isMissing = push?.branches.some(({ now }) => now === null) ?? false
  const isBusy = settle.isPending || query.isFetching
  const answer = (isOurs: boolean) => () =>
    push && settle.mutate({ viewer, id: push.id, isOurs, branches: push.branches.map(({ name, now }) => ({ name, commit: now })) })

  return (
    <section className={`${noteStyles.note} ${styles.unclear}`} data-tone="warning" aria-labelledby="unclear-push">
      <div>
        <h2 id="unclear-push" className={styles.noteTitle}>
          It is not known whether a push arrived
        </h2>
        {canStillPush ? 'The run can’t push anything else until someone has looked at ' : 'This run won’t push again. For its record, someone has to look at '}
        {push && push.branches.length > 1 ? 'these branches' : 'this branch'}
        {push ? ` in ${push.repository}` : ''}.
      </div>
      {query.isError && (
        <p role="alert" className={styles.reason}>
          {messageOf(query.error, 'The branches could not be read.')}{' '}
          <button type="button" className={noteStyles.textButton} onClick={() => void query.refetch()}>
            Try again
          </button>
        </p>
      )}
      {push && (
        <>
          <ul className={styles.unclearBranches}>
            {push.branches.map(({ name, before, pushed, now }) => (
              <li key={name}>
                <code>{name}</code>
                <span>
                  {before ? at('It was at', before) : 'It did not exist before.'} {pushed && at('The push was to move it to', pushed)}{' '}
                  {now ? at('Now it is at', now) : 'It does not exist now.'}
                </span>
              </li>
            ))}
          </ul>
          <button type="button" className={`${noteStyles.textButton} ${styles.wholeCommits}`} aria-expanded={showsWhole} onClick={() => setShowsWhole(!showsWhole)}>
            {showsWhole ? 'Show short commits' : 'Show full commits'}
          </button>
          {push.canSettle ? (
            <>
              <p>
                {isMissing
                  ? 'What does not exist can’t be this run’s work, so all you can say is no.'
                  : canStillPush
                    ? 'Is what is there now this run’s work? If you say yes, the run can add to it, but never rewrite it.'
                    : 'Is what is there now this run’s work? Your answer is only noted. It changes nothing in the repository.'}
              </p>
              <div className={styles.row}>
                <Button size="sm" variant="secondary" className={styles.button} disabled={isBusy || isMissing} onClick={answer(true)}>
                  Yes, it is
                </Button>
                <Button size="sm" variant="secondary" className={styles.button} disabled={isBusy} onClick={answer(false)}>
                  No, or I’m not sure
                </Button>
              </div>
            </>
          ) : (
            <p>Only someone who can change the repository can settle this.</p>
          )}
        </>
      )}
      {settle.isError && (
        <p role="alert" className={styles.reason}>
          {messageOf(settle.error, 'That could not be saved. Try again.')}
        </p>
      )}
    </section>
  )
}
