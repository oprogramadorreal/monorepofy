// Reads branches and remotes from the files in .git, without Git. Starting a program takes about a
// tenth of a second on some Windows computers, and a folder can hold dozens of repositories.
import { readdir, readFile, stat } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve } from 'node:path'

const readText = (file) => readFile(file, 'utf8').catch(() => null)
const timeOf = (file) => stat(file).then(({ mtimeMs }) => mtimeMs, () => null)

/** Branches that work goes into, not where it's done. */
export const LONG_LIVED = ['main', 'master', 'trunk', 'develop', 'development', 'dev', 'staging', 'production', 'release']

/**
 * What a repository has: its branches, its remotes and what's checked out. Null when it can't tell, and
 * then Git has to be asked.
 * @param {{ remote?: string | null, base?: string | null }} [chosen] What Orca's project settings say.
 */
export async function readRepository(folder, chosen = {}) {
  const { own, shared, isLinked } = await gitFolders(folder)
  const [headText, configText, packed, inside, fetchedAt] = await Promise.all([
    readText(join(own, 'HEAD')),
    readText(join(shared, 'config')),
    readPacked(join(shared, 'packed-refs')),
    readdir(own).catch(() => []),
    timeOf(join(own, 'FETCH_HEAD'))
  ])
  const config = readConfig(configText ?? '')
  const isOtherFormat = config.some(({ section, key, value }) => section === 'extensions' && key === 'refstorage' && value !== 'files')
  if (headText === null || configText === null || isOtherFormat) return null

  /** The commit of a branch, or null when there's no such branch. */
  const tipOf = async (ref) => (await readText(join(shared, ref)))?.trim() || packed.get(ref) || null
  /** Every step of a branch that Git remembers, from the oldest to the newest. Many can ask about the same branch. */
  const steps = new Map()
  const stepsOn = (name) => {
    if (!steps.has(name)) steps.set(name, readText(join(shared, 'logs/refs/heads', name)).then(readSteps))
    return steps.get(name)
  }
  /**
   * The commits that somebody made on a branch, the newest last, as far as Git remembers. What only came from another
   * branch isn't one. A rebase makes new ones out of them, or finds that all of them are in the other branch already.
   */
  const madeOn = async (name) => {
    const isCommit = ({ what }) => /^(commit|cherry-pick|revert|am)\b/.test(what)
    const steps = await stepsOn(name)
    const first = steps.findIndex(isCommit)
    const made = first < 0 ? [] : steps.slice(first).filter((step) => isCommit(step) || /^(rebase|pull)\b.* onto /.test(step.what))
    return made.map((step) => ({ id: step.after, isNew: isCommit(step) || !step.what.endsWith(` ${step.after}`) }))
  }
  /** When somebody made a branch here and with which commit, or null when Git doesn't remember that. */
  const madeFrom = async (name) => {
    const [first] = await stepsOn(name)
    return first && /^0+$/.test(first.before) ? { at: first.at, id: first.after } : null
  }
  /** Where a branch was before and after somebody merged another one into it here, or null. That can be gone since. */
  const mergedInto = async (name, other, since) => {
    const names = ['', 'refs/heads/', ...remotes.flatMap((remote) => [`${remote.name}/`, `refs/remotes/${remote.name}/`])].map((start) => `${start}${other}`)
    // Git names it at the end of the command, or in the usual message after conflicts.
    const nameIn = (what) => (what.match(/^(?:merge|pull) (?:.* )?(\S+): /) ?? what.match(/^commit \(merge\): Merge (?:remote-tracking )?branch '([^']+)'/))?.[1]
    // Git only writes down the second.
    const step = (await stepsOn(name)).findLast(({ at, what }) => at + 1000 > since && names.includes(nameIn(what)))
    return step ? { base: step.before, head: step.after } : null
  }
  const busy = busyWith(inside)
  const target = headText.match(/^ref: refs\/heads\/(.+?)\s*$/)?.[1]
  // In the middle of a rebase there's no branch, but everybody knows which one it is.
  const rebased = busy === 'rebase' ? await rebasedBranch(own) : null
  const branch = target ?? rebased
  const head = target ? await tipOf(`refs/heads/${target}`) : headText.trim()
  const { remotes, remote, isFollowed } = remotesIn(config, chosen)
  const worktrees = isLinked ? [] : await worktreesOf(shared)
  const elsewhere = new Set(worktrees.map((worktree) => worktree.branch))
  // A worktree only answers for its own branch. The others are the original's.
  const names = isLinked ? [branch].filter(Boolean) : await branchNames(shared, packed)
  const branches = await Promise.all(names.filter((name) => name === branch || !elsewhere.has(name)).map(async (name) => ({
    name,
    head: name === branch ? head : await tipOf(`refs/heads/${name}`),
    // Git writes down every time a branch moves. Without that, the file of the branch itself is as good.
    date: (await timeOf(join(shared, 'logs/refs/heads', name))) ?? (await timeOf(join(shared, 'refs/heads', name))),
    ...settingsOf(config, name, remotes)
  })))
  // Then there are no files in it, only in its worktrees.
  const isBare = !isLinked && config.findLast(({ section, key }) => section === 'core' && key === 'bare')?.value === 'true'
  const look = { folder, gitFolder: shared, isLinked, isBare, busy, branch, head, branches, worktrees, remotes, remote, isFollowed, fetchedAt, tipOf, madeOn, madeFrom, mergedInto }
  return { ...look, mainBranch: withoutRemote(chosen.base, remote) ?? (await mainBranchOf(look, isLinked ? await branchNames(shared, packed) : names)) }
}

const readSteps = (text) => [...(text ?? '').matchAll(/^(\S+) (\S+) .*? (\d+) [+-]\d+\t(.*)$/gm)].map(([, before, after, time, what]) => ({ before, after, at: Number(time) * 1000, what }))

/** People also write origin/develop when they mean develop. */
export const withoutRemote = (branch, remote) => (branch && remote && branch.startsWith(`${remote}/`) ? branch.slice(remote.length + 1) : branch) || null

/** Where a repository keeps its files. A worktree has its own HEAD, and shares the rest. */
async function gitFolders(folder) {
  const dot = join(folder, '.git')
  const link = (await readText(dot))?.match(/^gitdir: (.+?)\s*$/m)?.[1]
  if (!link) return { own: dot, shared: dot, isLinked: false }
  const own = resolve(folder, link)
  const common = await readText(join(own, 'commondir'))
  return { own, shared: common ? resolve(own, common.trim()) : own, isLinked: common !== null }
}

function busyWith(inside) {
  if (inside.includes('rebase-merge') || inside.includes('rebase-apply')) return 'rebase'
  if (inside.includes('MERGE_HEAD')) return 'merge'
  if (inside.includes('CHERRY_PICK_HEAD')) return 'cherry-pick'
  return inside.includes('REVERT_HEAD') ? 'revert' : null
}

async function rebasedBranch(own) {
  const name = (await readText(join(own, 'rebase-merge/head-name'))) ?? (await readText(join(own, 'rebase-apply/head-name')))
  return name?.match(/^refs\/heads\/(.+?)\s*$/)?.[1] ?? null
}

/** The refs that Git put together in one file. It's read again only when it changed. */
const packedFiles = new Map()
async function readPacked(file) {
  const mark = await stat(file).then(({ size, mtimeMs }) => `${size}-${mtimeMs}`, () => null)
  if (!mark) return new Map()
  const known = packedFiles.get(file)
  if (known?.mark === mark) return known.refs
  const refs = new Map([...((await readText(file)) ?? '').matchAll(/^([0-9a-f]{40,}) (refs\/\S+)$/gm)].map(([, id, ref]) => [ref, id]))
  packedFiles.set(file, { mark, refs })
  return refs
}

async function branchNames(shared, packed) {
  const prefix = 'refs/heads/'
  const root = join(shared, prefix)
  const entries = await readdir(root, { recursive: true, withFileTypes: true }).catch(() => [])
  const loose = entries
    .filter((entry) => entry.isFile() && !entry.name.endsWith('.lock'))
    .map((entry) => join(entry.parentPath, entry.name).slice(root.length).replaceAll('\\', '/').replace(/^\//, ''))
  const others = [...packed.keys()].filter((ref) => ref.startsWith(prefix)).map((ref) => ref.slice(prefix.length))
  return [...new Set([...loose, ...others])].sort()
}

/**
 * The other folders that have a branch of this repository checked out. A folder only counts when it says
 * so itself: it can be gone, or belong to another repository by now.
 */
async function worktreesOf(shared) {
  const names = await readdir(join(shared, 'worktrees')).catch(() => [])
  const found = await Promise.all(names.map(async (name) => {
    const own = join(shared, 'worktrees', name)
    const [link, head] = await Promise.all([readText(join(own, 'gitdir')), readText(join(own, 'HEAD'))])
    if (!link) return null
    const folder = dirname(resolve(own, link.trim()))
    const back = (await readText(join(folder, '.git')))?.match(/^gitdir: (.+?)\s*$/m)?.[1]
    if (!back || relative(resolve(folder, back), own) !== '') return null
    return { folder, branch: head?.match(/^ref: refs\/heads\/(.+?)\s*$/)?.[1] ?? (await rebasedBranch(own)) }
  }))
  return found.filter(Boolean)
}

/** The folder of the repository that a worktree was made from, or null when it isn't a worktree of one. */
export async function originalOf(folder) {
  const { shared, isLinked } = await gitFolders(folder)
  return isLinked && basename(shared) === '.git' ? dirname(shared) : null
}

/** Every setting in a Git configuration file, in order. */
export function readConfig(text) {
  const found = []
  let section = ''
  let name = null
  for (const line of text.replace(/\\\r?\n/g, '').split(/\r?\n/)) {
    const head = line.match(/^\s*\[\s*([\w.-]+)(?:\s+"((?:[^"\\]|\\.)*)")?\s*\]/)
    if (head) {
      section = head[1].toLowerCase()
      name = head[2]?.replace(/\\(.)/g, '$1') ?? null
    }
    const item = (head ? line.slice(head[0].length) : line).match(/^\s*([A-Za-z][\w-]*)\s*=\s*(.*)$/)
    if (item) found.push({ section, name, key: item[1].toLowerCase(), value: plain(item[2]) })
  }
  return found
}

/** A value without its quotes and without the comment behind it. */
function plain(text) {
  let value = ''
  let isQuoted = false
  for (let i = 0; i < text.length; i++) {
    const letter = text[i]
    if (letter === '\\') value += { n: '\n', t: '\t' }[text[++i]] ?? text[i] ?? ''
    else if (letter === '"') isQuoted = !isQuoted
    else if (!isQuoted && (letter === '#' || letter === ';')) break
    else value += letter
  }
  return value.trim()
}

const valueOf = (config, section, name, key) => config.findLast((item) => item.section === section && item.name === name && item.key === key)?.value || null

/**
 * The remotes in a Git configuration, and which one is the usual one.
 * @param {{ section: string, name: string | null, key: string, value: string }[]} config
 */
export function remotesIn(config, chosen) {
  const remotes = config
    .filter(({ section, key }) => section === 'remote' && key === 'url')
    .map(({ name, value }) => ({ name, url: value, pushUrl: valueOf(config, 'remote', name, 'pushurl') ?? value }))
    .sort((a, b) => Number(b.name === 'origin') - Number(a.name === 'origin'))
  const remote = (remotes.find(({ name }) => name === chosen.remote) ?? remotes[0])?.name ?? null
  // Without this setting, Git doesn't remember what's on the remote. A clone made with --bare doesn't have it.
  return { remotes, remote, isFollowed: Boolean(valueOf(config, 'remote', remote, 'fetch')) }
}

/**
 * What the settings say about a branch: the remote branch that it follows, the remote that it goes to when somebody
 * chose one for that, and what it started from. Orca writes down the last one.
 */
export function settingsOf(config, branch, remotes) {
  const of = (key) => valueOf(config, 'branch', branch, key)
  // It can be an address too.
  const named = (remote) => remotes.find(({ url }) => url === remote)?.name ?? remote
  const remote = named(of('remote'))
  const name = of('merge')?.match(/^refs\/heads\/(.+)$/)?.[1]
  return {
    upstream: remote && remote !== '.' && name ? { remote, name, ref: `refs/remotes/${remote}/${name}` } : null,
    pushRemote: named(of('pushremote') ?? valueOf(config, 'remote', null, 'pushdefault')),
    startedFrom: of('base')
  }
}

/** The branch that the others go into. The remote says which one, when somebody cloned it. */
async function mainBranchOf({ remote, tipOf }, names) {
  const pointer = remote && (await tipOf(`refs/remotes/${remote}/HEAD`))
  const named = pointer?.match(/^ref: refs\/remotes\/[^/]+\/(.+)$/)?.[1]
  if (named) return named
  for (const name of ['main', 'master', 'trunk', 'develop']) {
    if (names.includes(name) || (remote && (await tipOf(`refs/remotes/${remote}/${name}`)))) return name
  }
  return names.length === 1 ? names[0] : null
}
