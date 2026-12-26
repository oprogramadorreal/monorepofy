// Every call to Orca's command line goes through this file, so an Orca update has one place to break.
import { existsSync } from 'node:fs'
import { realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { Problem } from './problem.mjs'
import { run } from './run.mjs'

/** As Orca names it: the owner of the repository it was installed from, or `local` for a folder. */
const pluginKeys = ['oprogramadorreal.monorepofy', 'local.monorepofy']

/**
 * Agents get the exact path in ORCA_CLI_COMMAND. A plugin's worker doesn't, but the program that runs it
 * is Orca's own, and the command line is in the same app. On a Mac that program is a helper deep inside
 * the app. The last two places are for a plain terminal.
 */
export function orcaExecutable({ env = process.env, platform = process.platform, program = process.execPath } = {}) {
  if (env.ORCA_CLI_COMMAND) return env.ORCA_CLI_COMMAND
  // On Linux, plain `orca` is usually the screen reader.
  const name = { win32: 'orca.exe', linux: 'orca-ide' }[platform] ?? 'orca'
  const resources = [
    env.ORCA_APP_RESOURCES_PATH,
    join(dirname(program), 'resources'),
    join(program.split(/[\\/]Contents[\\/]/)[0], 'Contents', 'Resources'),
    env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'Programs', 'orca', 'resources'),
    '/Applications/Orca.app/Contents/Resources'
  ]
  return resources.filter(Boolean).map((folder) => join(folder, 'bin', name)).find((file) => existsSync(file)) ?? null
}

/**
 * What Orca says to that, also when it's no. Null when it says nothing. Not from a project: a sandboxed Orca leaves a
 * debug.log wherever it runs.
 */
async function call(args, timeoutMs = 15_000) {
  const program = orcaExecutable()
  if (!program) return null
  const { stdout } = await run(program, [...args, '--json'], { cwd: tmpdir(), timeoutMs })
  try {
    return JSON.parse(stdout)
  } catch {
    return null
  }
}

/** What Orca answers, or null when it doesn't. */
async function ask(args) {
  const reply = await call(args)
  return reply?.ok ? reply.result : null
}

const isLocal = (host) => (host ?? 'local') === 'local'

/**
 * The projects in Orca that can hold several repositories, as far as they're on this computer. `members` are
 * the repositories that somebody chose. In a plain folder nobody chose any, so it's null: everything in there
 * belongs to it. The answer is null when Orca doesn't give one, and then the folders have to speak for themselves.
 */
export async function projectsInOrca() {
  const [projects, repos] = await Promise.all([ask(['project', 'list']), ask(['repo', 'list'])])
  if (!projects || !repos) return null
  const here = (repos.repos ?? []).filter(({ connectionId, executionHostId }) => !connectionId && isLocal(executionHostId))
  const folderOf = new Map(await Promise.all(here.map(async ({ id, path }) => [id, await realOf(path)])))
  const found = await Promise.all((projects.projects ?? []).map(async ({ id, displayName, kind, sourceRepoIds = [], members = [] }) => {
    const folder = sourceRepoIds.map((source) => folderOf.get(source)).find(Boolean)
    const git = await Promise.all(members
      .filter((member) => member.kind === 'git' && isLocal(member.sourceHostId))
      .map(async (member) => ({ name: member.displayName, folder: member.sourcePath ? await realOf(member.sourcePath) : folderOf.get(member.repoId), remote: member.defaultRemote ?? null, base: member.defaultBaseBranch ?? null, about: member.description ?? null })))
    const there = git.filter((member) => member.folder)
    return folder && (there.length || kind === 'folder') ? { id, name: displayName, folder, members: there.length ? there : null } : null
  }))
  return found.filter(Boolean)
}

/**
 * A folder can be behind a link, and Git and Windows don't use the same slashes. Everything that's known about a project
 * is about the real folders, and this compares many of them as text later.
 */
const realOf = (path) => realpath(path).catch(() => resolve(path))

/** Shows the panel in the right sidebar. An installed plugin and a folder in development have other names. */
export async function openPanel() {
  for (const key of pluginKeys) if (await ask(['plugin', 'open', key, '--panel=changes'])) return
}

/**
 * The agent that the person chose for new tabs. Orca marks none when they let it choose, when they want no agent there,
 * or when theirs isn't installed anymore. Then this doesn't take another one, also when there's only one: they decide
 * which company gets to read their code.
 */
async function defaultAgent(where) {
  const agents = (await ask(['agent', 'installed', where]))?.agents
  if (!agents) throw new Problem("Orca didn't say which agents it has. Try again in a moment.")
  if (!agents.length) throw new Problem("Orca can't find an agent on this computer. Install one, or turn one on in Settings → Agents.")
  const agent = agents.find((item) => item.default)
  if (!agent) throw new Problem("Choose a default agent in Settings → Agents first. Auto isn't enough, because Orca doesn't say which one that is.")
  return agent
}

/** What Orca says when the agent got its first message: it's in the chat, or in the terminal. */
const ARRIVED = ['journaled', 'handed-to-terminal']

/**
 * Opens the default agent in a new tab of a workspace and gives it something to do. It's a chat or a terminal, as the
 * person likes that agent, and Orca shows the tab right away.
 * @returns {Promise<{ isAsked: boolean }>} Whether it got that for sure. Otherwise only the tab is there.
 */
export async function openAgent({ folder, prompt }) {
  const where = `--worktree=path:${folder}`
  const { id, name } = await defaultAgent(where)
  // With the value in the same word, a text can't become an option.
  const args = ['agent', 'launch', `--agent=${id}`, where, `--prompt=${prompt}`, '--focus']
  // Orca waits up to a minute for the agent to be ready, for example while somebody says that they trust the folder.
  let reply = await call(args, 75_000)
  // Only the answer got lost, and the agent can be there. With this ID, Orca tells about that one and never opens another.
  const lost = reply?.error?.data?.operationId
  if (lost) reply = await call([...args, `--retry-launch=${lost}`])
  if (reply?.ok) return { isAsked: ARRIVED.includes(reply.result.prompt?.outcome) }
  if (!reply || lost) throw new Problem(`Orca didn't say whether it opened ${name}. Look for a new tab before you press again.`)
  throw new Problem(`Orca couldn't open ${name}: ${reply.error?.message ?? "it didn't say why"}`)
}
