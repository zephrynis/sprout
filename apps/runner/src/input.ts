/**
 * Everything a runner accepts, and the checks on it. Each backend parses with these before
 * acting, so that a caller can only fill in a few values and never choose an image, a mount,
 * a user, a limit or a network. Unknown fields are refused, not ignored.
 */
import { z } from 'zod'
import { RunnerError } from './error.ts'

/** Ids end up in the names of containers and volumes. */
export const idSchema = z.uuid()

export const stageSchema = z.enum(['fetch', 'work'])

export const cursorSchema = z.int().min(0)

const commit = z
  .string()
  .regex(/^([0-9a-f]{40}|[0-9a-f]{64})$/, 'Must be a full commit ID')
  // To git this means "nothing", and pushing nothing to a branch deletes it.
  .refine((id) => !/^0+$/.test(id), { message: 'Must be a full commit ID' })

/** `owner/name`, with more levels on GitLab. It also names the repository's folder. */
const repositoryName = z
  .string()
  .max(300)
  .regex(/^[\w.-]+(\/[\w.-]+)+$/, 'Must look like owner/name')
  .refine((name) => name.split('/').every((part) => !/^\.+$/.test(part) && !part.startsWith('-') && part !== '.git'), {
    message: 'Has a part that is not allowed',
  })

/** Stricter than git's own rules for branch names, so it needs no quoting anywhere. */
const branchName = z
  .string()
  .max(200)
  .regex(/^[A-Za-z0-9_][\w.+@#-]*(\/[A-Za-z0-9_][\w.+@#-]*)*$/, 'Not an allowed branch name')
  .refine((name) => !name.includes('..') && !name.split('/').some((part) => part.endsWith('.') || part.endsWith('.lock')), {
    message: 'Not an allowed branch name',
  })

/**
 * Where git connects. A password belongs in `token`, which is never shown or logged.
 *
 * The text itself is checked, because git gets the text. `URL` repairs what it reads: it drops
 * newlines, escapes other control characters and adds missing slashes. Here it only checks the
 * host and port. Escapes such as `%0a` are refused, because git decodes them.
 */
const gitUrl = z
  .string()
  .max(500)
  .refine(
    (value) =>
      /^https:\/\/([\w.-]+|\[[0-9A-Fa-f:.]+\])(:[0-9]+)?(\/[\w.~+-]+)+\/?$/.test(value) &&
      !value.split('/').some((part) => /^\.+$/.test(part)) &&
      URL.canParse(value),
    { message: 'Must be a plain https:// address of a repository, without a password, query, fragment or escapes' },
  )

/** Handed over on standard input, so it must stay on one line. */
const oneLine = (max: number) => z.string().min(1).max(max).regex(/^[^\p{Cc}]+$/u, 'Must be a single line')

const unique = <T>(items: T[], key: (item: T) => string) => new Set(items.map(key)).size === items.length

export const fetchInputSchema = z.strictObject({
  repository: repositoryName,
  url: gitUrl,
  /** The commits the API read. If a branch has moved on, the exact commit is still what is fetched. */
  branches: z.array(z.strictObject({ name: branchName, commit })).min(1).max(50),
  /** Reads this one repository. */
  token: oneLine(5000),
})
export type FetchInput = z.infer<typeof fetchInputSchema>

/** The programs that can do the work. An account belongs to one of them. */
export const agentNameSchema = z.enum(['claude', 'codex'])
export type AgentName = z.infer<typeof agentNameSchema>

export const workInputSchema = z.strictObject({
  /** Whose sign-in to use: `volume_id` of their account. It also decides which program does the work. */
  account: idSchema,
  /** The exact text the starter saw. */
  prompt: z.string().min(1).max(200_000),
  /** As the program calls it. Without one, the program chooses. It ends up in a command, so it cannot look like an option. */
  model: z
    .string()
    .max(100)
    .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/, 'Not the name of a model')
    .optional(),
  /** What the agent needs in order to publish. Without it, publishing is not offered to it. */
  publish: z
    .strictObject({
      /** The run's own set of branches, such as `sprout/spr-57-k3f9`. The agent names only what comes after it. */
      prefix: branchName,
      /** Who the agent's commits are from. The check refuses every other committer. */
      committerEmail: oneLine(320),
    })
    .optional(),
  /** Whether the agent is offered to read and write comments on the run's issue, and to set its status. */
  issue: z.boolean().optional(),
  /** Whether the agent may ask for repositories while it works. Without it, asking is not offered to it. */
  canOpen: z.boolean().optional(),
  /**
   * The agent can only read files. It gets no tool that runs a command, so nothing of the repository's
   * code ever runs, and nothing it reads can be sent anywhere but to the maker of the program.
   */
  readOnly: z.literal(true).optional(),
}).refine(({ publish, issue, canOpen, readOnly }) => !(readOnly && (publish || issue || canOpen)), {
  message: 'Cannot publish, open repositories or use the issue if it can only read',
  path: ['readOnly'],
})
export type WorkInput = z.infer<typeof workInputSchema>

export interface StageInput {
  fetch: FetchInput
  work: WorkInput
}

export const signInCodeSchema = oneLine(5000)

/**
 * What pays for the work: a plan, or API billing. For the latter Claude Code signs in to Anthropic's
 * Console, and Codex takes a key of OpenAI's API, which is entered like a code.
 */
export const signInMethodSchema = z.enum(['subscription', 'console', 'api_key'])
export type SignInMethod = z.infer<typeof signInMethodSchema>

/**
 * What the agent may ask for. **Never trusted:** repository code can send these as well. A
 * request that does not have this shape is turned down by the runner and never reaches the API.
 */
export const agentAskSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('open'), repository: repositoryName }),
  z.strictObject({ kind: z.literal('sync'), repository: repositoryName }),
  z.strictObject({
    kind: z.literal('publish'),
    repository: repositoryName,
    /** From the bottom of the stack to the top. */
    branches: z
      .array(
        z.strictObject({
          name: branchName,
          commit,
          title: z.string().min(1).max(300),
          description: z.string().max(60_000),
        }),
      )
      .min(1)
      .max(50)
      .refine((branches) => unique(branches, (branch) => branch.name), { message: 'Names a branch twice' }),
  }),
  // These three name no issue: it is always the one the run was started from, which only the API knows.
  z.strictObject({
    kind: z.literal('comment'),
    body: z.string().min(1).max(10_000),
    /** The comment it answers. */
    replyTo: z.uuid().optional(),
  }),
  z.strictObject({
    kind: z.literal('read_comments'),
    /** Only those after this one. Otherwise all since the run was started. */
    after: z.uuid().optional(),
  }),
  z.strictObject({ kind: z.literal('set_status'), status: z.enum(['todo', 'in_progress']) }),
])
export type AgentAsk = z.infer<typeof agentAskSchema>

/** What the API allows for one publish request, after its own checks. */
export const allowedPushSchema = z
  .strictObject({
    repository: repositoryName,
    url: gitUrl,
    /** The run's own set of branches, such as `sprout/spr-57-k3f9`. Nothing outside it is pushed. */
    prefix: branchName,
    /** From the bottom of the stack to the top. All of them move, or none. */
    branches: z
      .array(
        z.strictObject({
          name: branchName,
          commit,
          /** Where the branch must be now. Null if it must not exist yet. */
          expected: commit.nullable(),
          /** False once anyone else has changed the branch. */
          mayRewrite: z.boolean(),
          /**
           * The run's branches above this one as Sprout last knew them, whether or not they move now.
           * `base` is the one right below. What is between the two must not end up in this branch.
           */
          above: z.array(z.strictObject({ name: branchName, commit, base: commit.nullable() })).max(50).optional(),
        }),
      )
      .min(1)
      .max(50)
      .refine((branches) => unique(branches, (branch) => branch.name), { message: 'Names a branch twice' }),
    /** Where the stack goes in the end. What it has belongs to no layer. */
    startingBranch: branchName,
    /** The run's starting commit. Older history is refused. */
    startingCommit: commit,
    /** The only committer the new commits may have. */
    committerEmail: oneLine(320),
    allowWorkflowChanges: z.boolean(),
    /** Writes to this repository, and maybe to others. So only the push gets it, which goes to `url` and nowhere else. */
    token: oneLine(5000),
  })
  .refine((allowed) => allowed.branches.every((branch) => branch.name.startsWith(`${allowed.prefix}/`)), {
    message: 'Has a branch outside the prefix',
    path: ['branches'],
  })
export type AllowedPush = z.infer<typeof allowedPushSchema>

export const answerSchema = z.strictObject({ ok: z.boolean(), message: z.string().max(10_000), freshBranchesOnly: z.literal(true).optional() })
/** The reply to an agent's request, passed on to it as text. */
export type Answer = z.infer<typeof answerSchema>

/**
 * How a container is given a value on standard input: as JSON on one line. The programs there read it with
 * `readline`, which also ends a line at U+2028 and U+2029, and JSON leaves those as they are. Any text that
 * people write can have them.
 */
export const toLine = (value: object) => `${JSON.stringify(value).replaceAll('\u2028', '\\u2028').replaceAll('\u2029', '\\u2029')}\n`

/** The checked value, or a RunnerError that says which field is wrong but never repeats a value. */
export function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value)
  if (result.success) return result.data
  const problems = result.error.issues.map((issue) =>
    // The names of unknown fields come from the caller too.
    [issue.path.join('.'), issue.code === 'unrecognized_keys' ? 'Has unknown fields' : issue.message].filter(Boolean).join(': '),
  )
  throw new RunnerError('invalid', problems.join('; '))
}
