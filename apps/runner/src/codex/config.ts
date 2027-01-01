/**
 * The settings Codex works with. Checked against version 0.180.0.
 *
 * Codex has no setting that keeps its own tools inside one folder while it can still read its sign-in,
 * and that sign-in is in the same container. So it gets none of them. All it can do goes through the
 * command server in another container, which has the files and never sees the sign-in. The container
 * of Codex does not have the files at all.
 */

export const toolsUrl = 'http://tools:8811/'

/** What is offered to it there, if the run may have it. */
const workTools = ['run', 'open', 'publish', 'comment', 'read_comments', 'set_status']
/** For work that only reads. Named here too, so that a command server that offers more changes nothing. */
const readTools = ['read_file', 'find_files', 'search']

const workInstructions = `The code is on another machine, under /work. You reach it only with the tools of sprout_tools.
Use its tool run for everything: to read files, to search and to run commands. To change files, write them with run too, for example with git apply or a here-document. Your own tool apply_patch does not work here.`

const readInstructions = `The code is on another machine, under /work. You reach it only with the tools of sprout_tools: read_file, find_files and search. You cannot run commands or change files. Your own tool apply_patch does not work here.`

/** Everything in Codex that runs something, reaches the network, or adds what nobody asked for. */
const featuresOff = [
  ...['shell_tool', 'unified_exec', 'shell_snapshot', 'view_image', 'image_generation', 'browser_use', 'in_app_browser', 'computer_use'],
  ...['apps', 'plugins', 'remote_plugin', 'hooks', 'goals', 'tool_suggest', 'sleep_tool', 'workspace_dependencies'],
]

export interface CodexConfig {
  readOnly: boolean
  /** When Codex gives up on a tool. */
  toolSeconds: number
  url?: string
}

/** As TOML. Every text in it is also one in JSON. */
export const configFor = ({ readOnly, toolSeconds, url = toolsUrl }: CodexConfig) => `
approval_policy = "never"
sandbox_mode = "read-only"
web_search = "disabled"
project_doc_max_bytes = 0
check_for_update_on_startup = false
cli_auth_credentials_store = "file"
include_environment_context = false
include_permissions_instructions = false
include_apps_instructions = false
developer_instructions = ${JSON.stringify(readOnly ? readInstructions : workInstructions)}
analytics.enabled = false
feedback.enabled = false
history.persistence = "none"
skills.include_instructions = false
skills.bundled.enabled = false
agents.enabled = false

[features]
${featuresOff.map((name) => `${name} = false`).join('\n')}

[mcp_servers.sprout_tools]
url = ${JSON.stringify(url)}
bearer_token_env_var = "TOOLS_TOKEN"
required = true
enabled_tools = ${JSON.stringify(readOnly ? readTools : workTools)}
default_tools_approval_mode = "approve"
tool_timeout_sec = ${toolSeconds}
`

/** Beside the settings. Without a place to run anything, `apply_patch` ends before it looks at a file. */
export const codexEnv = { CODEX_EXEC_SERVER_URL: 'none' }

export const codexArguments = (model?: string) => ['exec', '--strict-config', '--json', '--ephemeral', '--skip-git-repo-check', ...(model ? ['--model', model] : []), '-']
