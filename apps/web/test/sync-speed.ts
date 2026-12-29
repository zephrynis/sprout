/** How long the copy of a large workspace takes. Not a test: `NODE_ENV=production node test/sync-speed.ts` prints it. */
import { createRandom, day, everything, issue, label, member, news, openModules, project, pull, repository, team } from './sync-helpers.ts'

const ISSUES = 10_000
const ROUNDS = 200

const modules = await openModules()
const { createCopy } = await modules.load('sync/copy.ts')
const { createViews } = await modules.load('sync/views.ts')
const random = createRandom(1)
const many = <T>(count: number, make: (id: string) => T) => Array.from({ length: count }, (_, index) => make(`${index}`))
const some = (count: number) => `${random.below(count)}`
const makeIssue = (id: string, more = {}) =>
  issue(id, {
    teamId: some(10), assigneeId: some(40), projectId: some(60), labelIds: [...new Set([some(30), some(30)])], status: random.one(['backlog', 'todo', 'in_progress', 'done']),
    parentId: Number(id) % 5 === 0 ? `${Number(id) + 1}` : null, createdAt: new Date(Date.UTC(2025, 0, 1) + Number(id) * 60_000).toISOString(), ...more,
  })
const rows = {
  team: many(10, team), label: many(30, label), member: many(40, member), project: many(60, (id) => project(id, { teamIds: [some(10)] })), repository: many(20, repository),
  issue: many(ISSUES, makeIssue),
  pull: many(1500, (id) => pull(id, { repositoryId: some(20), number: Number(id), issueIds: [some(ISSUES)], state: Number(id) < 500 ? 'merged' : 'open' })),
  notification: many(1000, (id) => news(id, { issueId: some(ISSUES) })),
}
const answer = JSON.stringify(everything(rows))

const took = (run: () => void) => {
  const before = performance.now()
  run()
  return performance.now() - before
}
const print = (what: string, times: number[]) => {
  const sorted = [...times].sort((a, b) => a - b)
  const at = (part: number) => `${sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * part))].toFixed(2)} ms`.padStart(10)
  console.log(`${what.padEnd(62)} median ${at(0.5)}   slowest ${at(1)}`)
}

const states = ['draft', 'open']
/** What is on screen with a list of issues: the sidebar, the list and what its filters offer. */
const showList = (views: any) => [
  views.teams(), views.projects(), views.notifications(Date.parse(day(9))), views.repositories(), views.members(), views.labels(), views.issues(), views.issues({ teamId: '1' }), views.issues({ projectId: '1' }),
]

const parsing: number[] = []
const filling: number[] = []
const showing: number[] = []
let copy: any
let views: any
for (let i = 0; i < 10; i++) {
  let parsed: object
  parsing.push(took(() => (parsed = JSON.parse(answer))))
  copy = createCopy()
  views = createViews(copy)
  filling.push(took(() => copy.replace(parsed)))
  showing.push(took(() => showList(views)))
}
console.log(`${ISSUES} issues, 1500 pull requests, 1000 notifications: ${(answer.length / 1e6).toFixed(1)} MB as JSON\n`)
print('read the answer', parsing)
print('fill the copy', filling)
print('put everything on a list page together', showing)

let version = 10
const step = (changed: object) => copy.apply({ from: version, to: ++version, ...changed })
const measure = (what: string, change: (round: number) => void, show = showList) => {
  show(views)
  const times: number[] = []
  for (let round = 0; round < ROUNDS; round++) times.push(took(() => (change(round), show(views))))
  print(what, times)
}
const row = (id: string, more = {}) => ({ ...copy.get('issue', id), ...more })
measure('one issue changes, on a list page', (round) => step({ rows: { issue: [row(some(ISSUES), { title: `Round ${round}` })] } }))
measure('the same with a page of pull requests', (round) => step({ rows: { issue: [row(some(ISSUES), { title: `Round ${round}` })] } }), (all) => [showList(all), all.pullRequests({ view: 'all', states }, []), all.issue('17')])
measure('one issue is created', (round) => step({ rows: { issue: [makeIssue(`${ISSUES + round}`)], team: [team('1', { nextIssueNumber: round })] } }))
measure('one issue is deleted', (round) => step({ deleted: { issue: [`${ISSUES + round}`] } }))
measure('someone changes one here, and it is made', (round) => {
  const id = some(ISSUES)
  const layer = copy.show({ effects: [{ entity: 'issue', id, change: (known: object) => ({ ...known, title: `Mine ${round}` }) }] })
  showList(views)
  copy.keep(layer, version + 1)
  step({ rows: { issue: [row(id)] } })
})
measure('100 issues change at once', (round) => step({ rows: { issue: many(100, () => row(some(ISSUES), { title: `Round ${round}` })) } }))
measure('a project with 1 in 60 of them is renamed', (round) => step({ rows: { project: [project('1', { name: `Round ${round}` })] } }))
measure('one pull request changes, on their page', (round) => step({ rows: { pull: [pull('700', { repositoryId: '1', title: `Round ${round}` })] } }), (all) => [showList(all), all.pullRequests({ view: 'all', states }, [])])
await modules.close()
