// Every call to Orca's command line goes through this file, so an Orca update has one place to break.
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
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

/** What Orca answers, or null when it doesn't. Not from a project: a sandboxed Orca leaves a debug.log wherever it runs. */
async function ask(args) {
  const program = orcaExecutable()
  if (!program) return null
  const { stdout } = await run(program, [...args, '--json'], { cwd: tmpdir(), timeoutMs: 15_000 })
  try {
    const reply = JSON.parse(stdout)
    return reply.ok ? reply.result : null
  } catch {
    return null
  }
}

/**
 * Orca's multi-repo projects on this computer, with the repositories that belong to each. Null when Orca
 * doesn't answer, and then the folders have to speak for themselves.
 */
export async function multiRepoProjects() {
  const [projects, repos] = await Promise.all([ask(['project', 'list']), ask(['repo', 'list'])])
  if (!projects || !repos) return null
  const folderOf = new Map((repos.repos ?? []).map(({ id, path }) => [id, path]))
  return (projects.projects ?? []).flatMap(({ displayName, sourceRepoIds = [], members = [] }) => {
    const folder = sourceRepoIds.map((id) => folderOf.get(id)).find(Boolean)
    const git = members
      .filter(({ kind, sourceHostId }) => kind === 'git' && (sourceHostId ?? 'local') === 'local')
      .map((member) => ({ name: member.displayName, folder: member.sourcePath ?? folderOf.get(member.repoId), remote: member.defaultRemote ?? null, base: member.defaultBaseBranch ?? null, about: member.description ?? null }))
      .filter((member) => member.folder)
    return folder && git.length ? [{ name: displayName, folder, members: git }] : []
  })
}

/** Shows the panel in the right sidebar. An installed plugin and a folder in development have other names. */
export async function openPanel() {
  for (const key of pluginKeys) if (await ask(['plugin', 'open', key, '--panel=changes'])) return
}
