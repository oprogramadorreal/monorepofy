// Reads branches and remotes from the files in .git, without Git. Starting a program takes about a
// tenth of a second on some Windows computers, and a folder can hold dozens of repositories.
import { readdir, readFile, stat } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import { isSame } from './paths.mjs'

const readText = (file) => readFile(file, 'utf8').catch(() => null)
const timeOf = (file) => stat(file).then(({ mtimeMs }) => mtimeMs, () => null)

/** Branches that work goes into, not where it's done. */
export const LONG_LIVED = ['main', 'master', 'trunk', 'develop', 'development', 'dev', 'staging', 'production', 'release']

/**
 * What a repository has: its branches, its remotes and what's checked out. Null when it can't tell, and
 * then Git has to be asked.
 * @param {{ folder?: string, remote?: string | null, base?: string | null }} [chosen] The repository as the project has
 *   it: its folder, and what Orca's project settings say.
 */
export async function readRepository(folder, chosen = {}) {
  const { own, shared, isLinked } = await gitFolders(folder)
  // Somebody can also have chosen a worktree. In that project, it stands for the whole repository.
  const isMain = chosen.folder ? isSame(chosen.folder, folder) : !isLinked
  const [headText, configText, packed, state] = await Promise.all([
    readText(join(own, 'HEAD')),
    readText(join(shared, 'config')),
    readPacked(join(shared, 'packed-refs')),
    stateIn(own)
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
  const isCommit = ({ what }) => /^(commit|cherry-pick|revert|am)\b/.test(what)
  const isRebase = ({ what }) => /^(rebase|pull)\b.* onto /.test(what)
  const isNew = (step) => isCommit(step) || (isRebase(step) && !step.what.endsWith(` ${step.after}`))
  /**
   * The commits that somebody made on a branch, the newest last, as far as Git remembers. What only came from another
   * branch isn't one. A rebase makes new ones out of them, or finds that all of them are in the other branch already.
   */
  const madeOn = async (name) => {
    const steps = await stepsOn(name)
    const first = steps.findIndex(isCommit)
    const made = first < 0 ? [] : steps.slice(first).filter((step) => isCommit(step) || isRebase(step))
    return made.map((step) => ({ id: step.after, isNew: isNew(step) }))
  }
  /** Which step of a branch made a commit, counted from the oldest one, or -1. A merge can make one too. */
  const stepThatMade = async (name, id) => (await stepsOn(name)).findLastIndex((step) => step.after === id && (isNew(step) || step.what.includes(': Merge made by ')))
  /** Whether a branch was at a commit at some time, or can have been when Git doesn't remember all of its steps. */
  const wasAt = async (name, id) => {
    const steps = await stepsOn(name)
    return !/^0+$/.test(steps[0]?.before ?? '') || steps.some(({ after }) => after === id)
  }
  /** Whether a branch had another name before, as far as Git remembers. */
  const wasCalled = async (name, before) => (await stepsOn(name)).some(({ what }) => what.startsWith(`Branch: renamed refs/heads/${before} to `))
  /** Whether somebody pushed to a branch of a remote from here. */
  const wasPushed = async (ref) => /\tupdate by push$/m.test((await readText(join(shared, 'logs', ref))) ?? '')
  /** See `pushesIn`. Most of the time, nobody needs to know. */
  let pushed = null
  const pushes = () => (pushed ??= branchNames(shared, packed).then((names) => pushesIn(shared, remotes, new Map(names.map((name) => [name, settingsOf(config, name, remotes).upstream])))))
  /** When somebody made a branch here and with which commit, or null when Git doesn't remember that. */
  const madeFrom = async (name) => {
    const [first] = await stepsOn(name)
    return first && /^0+$/.test(first.before) ? { at: first.at, id: first.after } : null
  }
  /**
   * Where a branch was before and after each time that somebody merged another one into it here, the newest first. With
   * `isForward`, it had nothing of its own, so Git only moved it. What was merged can be gone since.
   */
  const mergesInto = async (name, other, since) => {
    const names = ['', 'refs/heads/', ...remotes.flatMap((remote) => [`${remote.name}/`, `refs/remotes/${remote.name}/`])].map((start) => `${start}${other}`)
    // Git names it at the end of the command, or in the usual message after conflicts.
    const nameIn = (what) => (what.match(/^(?:merge|pull) (?:.* )?(\S+): /) ?? what.match(/^commit \(merge\): Merge (?:remote-tracking )?branch '([^']+)'/))?.[1]
    // Git only writes down the second.
    return (await stepsOn(name)).filter(({ at, what }) => at + 1000 > since && names.includes(nameIn(what))).map(({ before, after, what }) => ({ base: before, head: after, isForward: what.endsWith(': Fast-forward') })).reverse()
  }
  const { busy } = state
  const target = branchIn(headText)
  // In the middle of a rebase there's no branch, but everybody knows which one it is.
  const rebased = busy === 'rebase' ? await rebasedBranch(own) : null
  const branch = target ?? rebased
  const head = target ? await tipOf(`refs/heads/${target}`) : headText.trim()
  const { remotes, remote, isFollowed, canHaveRule } = remotesIn(config, chosen)
  // Then there are no files in it, only in its worktrees.
  const hasNoFiles = config.findLast(({ section, key }) => section === 'core' && key === 'bare')?.value === 'true'
  const original = isMain && isLinked && !hasNoFiles ? await originalOf(folder) : null
  const others = isMain ? await worktreesOf(shared) : []
  const worktrees = [original && { folder: original, branch: await branchAt(shared) }, ...others].filter((other) => other && !isSame(other.folder, folder))
  const elsewhere = new Set(worktrees.map((worktree) => worktree.branch))
  // A worktree only answers for its own branch. The others are the original's.
  const names = isMain ? await branchNames(shared, packed) : [branch].filter(Boolean)
  const branches = await Promise.all(names.filter((name) => name === branch || !elsewhere.has(name)).map(async (name) => ({
    name,
    head: name === branch ? head : await tipOf(`refs/heads/${name}`),
    // Git writes down every time a branch moves. Without that, the file of the branch itself is as good.
    date: (await timeOf(join(shared, 'logs/refs/heads', name))) ?? (await timeOf(join(shared, 'refs/heads', name))),
    ...settingsOf(config, name, remotes)
  })))
  const look = { folder, gitFolder: shared, isBare: !isLinked && hasNoFiles, ...state, branch, head, branches, worktrees, remotes, remote, isFollowed, canHaveRule, settings: configText, tipOf, madeOn, stepThatMade, madeFrom, wasAt, wasCalled, wasPushed, pushes, mergesInto }
  return { ...look, mainBranch: withoutRemote(chosen.base, remote) ?? (await mainBranchOf(look, isMain ? names : await branchNames(shared, packed))) }
}

/**
 * What somebody is in the middle of in a checkout, and when Git got something from a remote there last. `fetchedFrom` is
 * the address of that one. Every worktree has its own answer, although all of them get what came.
 */
async function stateIn(own) {
  const inside = await readdir(own).catch(() => [])
  // When it didn't work, Git leaves an empty file.
  const fetched = inside.includes('FETCH_HEAD') ? await readText(join(own, 'FETCH_HEAD')) : null
  if (fetched) return { busy: busyWith(inside), fetchedAt: await timeOf(join(own, 'FETCH_HEAD')), fetchedFrom: fetched.match(/^\S+\t[^\t]*\t(?:[a-z -]+ '.+' of )?(.+)$/m)?.[1] ?? null }
  // A new clone has everything, and Git only writes down that it's one.
  const [first] = readSteps((await readText(join(own, 'logs/HEAD')))?.split('\n', 1)[0].concat('\n'))
  const cloned = first?.what.match(/^clone: from (.+)$/)?.[1]
  return { busy: busyWith(inside), fetchedAt: cloned ? first.at : null, fetchedFrom: cloned ?? null }
}

/** The same for a repository that keeps its branches in another way, and where it keeps everything. */
export async function stateAt(folder) {
  const { own, shared } = await gitFolders(folder)
  return { gitFolder: shared, ...(await stateIn(own)) }
}

/** The commit of each branch that the last fetch in a checkout got, by its name on the remote. */
export async function fetchedIn(folder) {
  const text = await readText(join((await gitFolders(folder)).own, 'FETCH_HEAD'))
  return new Map([...(text ?? '').matchAll(/^([0-9a-f]{40,})\t[^\t]*\tbranch '(.+)' of /gm)].map(([, id, name]) => [name, id]))
}

const readSteps = (text) => [...(text ?? '').matchAll(/^(\S+) (\S+) .*? (\d+) [+-]\d+\t(.*)$/gm)].map(([, before, after, time, what]) => ({ before, after, at: Number(time) * 1000, what }))

/** People also write origin/develop when they mean develop. */
export const withoutRemote = (branch, remote) => (branch && remote && branch.startsWith(`${remote}/`) ? branch.slice(remote.length + 1) : branch) || null

/** Where a repository keeps its files. A worktree has its own HEAD, and shares the rest. */
export async function gitFolders(folder) {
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
  if (inside.includes('REVERT_HEAD')) return 'revert'
  return inside.includes('BISECT_LOG') ? 'bisect' : null
}

/**
 * Whether somebody has another branch checked out in a folder by now. Where Git keeps its branches in another way, the
 * files don't say so.
 */
export async function isSwitched(folder, branch) {
  const now = await branchAt((await gitFolders(folder)).own)
  return now !== branch && now !== '.invalid'
}

/** The branch that's checked out where Git keeps this. */
const branchAt = async (own) => branchIn(await readText(join(own, 'HEAD'))) ?? rebasedBranch(own)

const branchIn = (headText) => headText?.match(/^ref: refs\/heads\/(.+?)\s*$/)?.[1] ?? null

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
  const loose = await namesIn(join(shared, prefix))
  const others = [...packed.keys()].filter((ref) => ref.startsWith(prefix)).map((ref) => ref.slice(prefix.length))
  return [...new Set([...loose, ...others])].sort()
}

/** The names of all files in a folder and the ones in it, as Git writes them. */
async function namesIn(root) {
  const entries = await readdir(root, { recursive: true, withFileTypes: true }).catch(() => [])
  return entries
    .filter((entry) => entry.isFile() && !entry.name.endsWith('.lock'))
    .map((entry) => join(entry.parentPath, entry.name).slice(root.length).replaceAll('\\', '/').replace(/^\//, ''))
}

/**
 * What somebody pushed last from here to each branch of a remote, and when, as far as Git remembers. No setting has to
 * say that a branch goes there. `by` are the branches here that have the same name or follow it.
 * @param {Map<string, { ref: string } | null>} upstreams What each branch here follows.
 */
async function pushesIn(shared, remotes, upstreams) {
  const by = new Map()
  for (const [name, upstream] of upstreams) for (const ref of new Set([upstream?.ref, ...remotes.map((remote) => `refs/remotes/${remote.name}/${name}`)])) by.set(ref, [...(by.get(ref) ?? []), name])
  const root = join(shared, 'logs/refs/remotes')
  const found = await Promise.all((await namesIn(root)).map(async (path) => {
    const last = readSteps(await readText(join(root, path))).findLast(({ what }) => what === 'update by push')
    const ref = `refs/remotes/${path}`
    return last && { ref, id: last.after, at: last.at, by: by.get(ref) ?? [] }
  }))
  return found.filter(Boolean)
}

/**
 * The worktrees of a repository. A folder only counts when it says so itself: it can be gone, or belong to another
 * repository by now.
 */
async function worktreesOf(shared) {
  const names = await readdir(join(shared, 'worktrees')).catch(() => [])
  const found = await Promise.all(names.map(async (name) => {
    const own = join(shared, 'worktrees', name)
    const link = await readText(join(own, 'gitdir'))
    if (!link) return null
    const folder = dirname(resolve(own, link.trim()))
    const back = (await readText(join(folder, '.git')))?.match(/^gitdir: (.+?)\s*$/m)?.[1]
    if (!back || relative(resolve(folder, back), own) !== '') return null
    return { folder, branch: await branchAt(own) }
  }))
  return found.filter(Boolean)
}

/** Every folder where a branch of a repository is checked out, this one first. */
export async function checkoutsOf(folder) {
  const { own, shared } = await gitFolders(folder)
  return [{ folder, branch: await branchAt(own) }, ...(await worktreesOf(shared)).filter((other) => !isSame(other.folder, folder))]
}

/** Where a repository keeps everything. It's the same folder for all its worktrees. */
export const gitFolderOf = async (folder) => (await gitFolders(folder)).shared

/** The folder of the repository that a worktree was made from, or null when it isn't a worktree of one. */
export async function originalOf(folder) {
  const { shared, isLinked } = await gitFolders(folder)
  const around = dirname(shared)
  return isLinked && isSame((await gitFolders(around)).shared, shared) ? around : null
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
  return {
    remotes,
    remote,
    // Without this setting, Git doesn't remember what's on the remote. A clone made with --bare doesn't have it.
    isFollowed: Boolean(valueOf(config, 'remote', remote, 'fetch')),
    // Somebody can say under which name Git pushes a branch, also in another file.
    canHaveRule: config.some(({ section, key }) => (section === 'remote' && key === 'push') || section.startsWith('include'))
  }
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

/** The commit of a branch right now. A look keeps the file with all of them as it was, and another Git can write that anew. */
export const tipNow = async (gitFolder, ref) => (await readText(join(gitFolder, ref)))?.trim() || (await readPacked(join(gitFolder, 'packed-refs'))).get(ref) || null

/** What people call the branch that the others go into. */
export const USUAL_MAIN = ['main', 'master', 'trunk', 'develop']

/** The branch that the remote says is the main one. Git writes that down for a clone. */
async function pointedAt({ remote, tipOf }) {
  const pointer = remote && (await tipOf(`refs/remotes/${remote}/HEAD`))
  return pointer?.match(/^ref: refs\/remotes\/[^/]+\/(.+)$/)?.[1] ?? null
}

/** The branch that the others go into. The remote says which one, when somebody cloned it. */
async function mainBranchOf(look, names) {
  const [first] = await usualIn(look, names)
  return (await pointedAt(look)) ?? first ?? (names.length === 1 ? names[0] : null)
}

/** The ones with a usual name that are here or on the remote. */
async function usualIn({ remote, tipOf }, names) {
  const isThere = await Promise.all(USUAL_MAIN.map(async (name) => names.includes(name) || Boolean(remote && (await tipOf(`refs/remotes/${remote}/${name}`)))))
  return USUAL_MAIN.filter((_, index) => isThere[index])
}

/**
 * The branch where a repository belongs while nobody works on something else in it. To compare some work with, a good
 * guess is enough, see `mainBranch`. This is for going there, so it's null unless somebody said which one it is, or only
 * one has a usual name.
 */
export async function defaultBranchOf(look, names, base) {
  const usual = await usualIn(look, names)
  return withoutRemote(base, look.remote) ?? (await pointedAt(look)) ?? (usual.length === 1 ? usual[0] : null)
}
