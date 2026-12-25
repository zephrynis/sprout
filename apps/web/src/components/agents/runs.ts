/** How a run is put in words, and its log in order. */
import { useEffect, useState } from 'react'
import { type AgentRun, type ReadableLog, type RunEvent, type RunPush, type RunState, isActive } from '@/lib/api/agents'

export const RUN_STATE: Record<RunState, { label: string; tone: 'neutral' | 'info' | 'success' | 'danger' }> = {
  queued: { label: 'Waiting', tone: 'neutral' },
  preparing: { label: 'Preparing', tone: 'info' },
  working: { label: 'Working', tone: 'info' },
  done: { label: 'Finished', tone: 'success' },
  failed: { label: 'Failed', tone: 'danger' },
  stopped: { label: 'Stopped', tone: 'neutral' },
  timed_out: { label: 'Out of time', tone: 'danger' },
}
export const stateOf = (run: AgentRun) => (run.isStopping ? { label: 'Stopping', tone: 'neutral' as const } : RUN_STATE[run.state])

/** What goes on while nothing is in the log yet. Most of the time before the work is containers starting. */
export function doingNow({ state, stage }: Pick<AgentRun, 'state' | 'stage'>) {
  if (state !== 'preparing') return 'Working…'
  if (stage === null) return 'Starting a container to fetch the repository…'
  return stage === 'fetch' ? 'Fetching the repository…' : 'Starting the agent’s containers…'
}

/** The run that someone was asked about, and whom the page showed then. */
export interface StopTarget {
  id: string
  viewer: string
}

/** Whether a question about stopping a run is still about what the page shows. If not, it must not be answered. */
export const isStillAbout = (target: StopTarget, run: AgentRun | undefined, viewer: string) =>
  run !== undefined && run.id === target.id && target.viewer === viewer && run.canManage && isActive(run)

const MINUTE = 60_000
/** "12 min". */
export function minutes(from: string, to: string | number) {
  const passed = Math.max(0, Math.floor((new Date(to).getTime() - new Date(from).getTime()) / MINUTE))
  return passed < 1 ? 'under 1 min' : `${passed} min`
}

/** The present moment, which moves on while something is going on. */
export function useNow(isRunning: boolean) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!isRunning) return
    const timer = setInterval(() => setNow(Date.now()), 10_000)
    return () => clearInterval(timer)
  }, [isRunning])
  return now
}

/** How long it has taken, or has been waiting. */
export const elapsed = (run: AgentRun, now: number) => minutes(run.startedAt ?? run.createdAt, run.endedAt ?? now)

const clock = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' })
const dayAndClock = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
export const timeOfDay = (iso: string) => clock.format(new Date(iso))

/** The API names moments in full, such as when a usage limit resets. */
export const reasonText = (reason: string) =>
  reason.replace(/\b\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?Z/g, (iso) => {
    const at = new Date(iso)
    return at.toDateString() === new Date().toDateString() ? clock.format(at) : dayAndClock.format(at)
  })

export type Entry = { key: string; at: string } & (
  | { kind: 'step'; text: string }
  | { kind: 'push'; push: RunPush }
  | { kind: 'pull'; pull: AgentRun['repositories'][number]['pullRequests'][number] }
  | Extract<RunEvent, { kind: 'message' }>
  | Extract<RunEvent, { kind: 'command' }>
  | Extract<RunEvent, { kind: 'files' }>
)

/** The agent's last words, once it has finished. They are shown above the log instead of in it. */
export function summaryOf(run: AgentRun, log: ReadableLog) {
  if (run.state !== 'done') return null
  return log.events.findLast((event) => event.kind === 'message') ?? null
}

/** Everything that happened, oldest first. */
export function timelineOf(run: AgentRun, log: ReadableLog): Entry[] {
  const summary = summaryOf(run, log)
  const happened: Entry[] = [
    ...log.events.filter((event) => event !== summary).map((event) => ({ ...event, key: `event-${event.sequence}` })),
    ...log.pushes.map((push) => ({ kind: 'push' as const, key: `push-${push.id}`, at: push.at, push })),
    // One that it goes on with was opened by an earlier run.
    ...(run.follows ? [] : run.repositories.flatMap(({ pullRequests }) => pullRequests)).map((pull) => ({ kind: 'pull' as const, key: `pull-${pull.id}`, at: pull.openedAt, pull })),
  ]
  // The sort keeps the order of those from the same moment.
  happened.sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime())
  const startedAt = run.startedAt ?? run.createdAt
  const first = log.startedFrom.map(({ repository, branch, commit }) => ({
    kind: 'step' as const, key: `start-${repository}`, at: startedAt, text: `Started from ${repository}, ${branch} at ${commit.slice(0, 7)}`,
  }))
  if (isActive(run) || !run.endedAt) return [...first, ...happened]
  return [...first, ...happened, { kind: 'step', key: 'end', at: run.endedAt, text: RUN_STATE[run.state].label }]
}

/** What a run did to the pull request it went on with. `pushes`: null for someone who may not read its log. */
export function followUpOutcome(run: Pick<AgentRun, 'state' | 'follows'>, pushes: Pick<RunPush, 'result' | 'reason'>[] | null) {
  const pull = `pull request #${run.follows!.number}`
  if (pushes === null) return `It went on with ${pull}. Look there for what it added.`
  const isDone = run.state === 'done'
  if (pushes.some(({ result }) => result === 'started' || result === 'unknown')) return `A push to ${pull} was under way, and may have arrived. Look at its branch.`
  if (pushes.some(({ result }) => result === 'done')) {
    return isDone ? `Added commits to ${pull}. Review them, then mark it ready yourself.` : `The commits it had added to ${pull} stay.`
  }
  const last = pushes.at(-1)
  const why = last?.result === 'refused' && last.reason ? ` Its last push was refused: ${last.reason}` : ''
  return `${isDone ? 'It finished without adding' : 'It had not added'} anything to ${pull}.${why}`
}
