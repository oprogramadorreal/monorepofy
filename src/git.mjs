// What Git says about the repositories in a folder. Everything here only reads: no fetch, no index
// refresh, nothing written to a repository.
import { existsSync, lstatSync } from 'node:fs'
import { lstat, readdir, readFile, readlink } from 'node:fs/promises'
import { join } from 'node:path'
import { readRepository, withoutRemote } from './repository.mjs'
import { run } from './run.mjs'

/** What Git answers, or null when it can't. A repository can name a program that watches its files, and this never starts it. */
async function git(cwd, args, input) {
  const { error, stdout } = await run('git', ['-c', 'core.fsmonitor=false', ...args], { cwd, input })
  return error ? null : stdout
}

/** Answers about commits never change, so each question is asked once, as long as there's room for them. */
const answers = new Map()
const MOST_LETTERS = 50_000_000
let letters = 0
async function gitOnce(cwd, args) {
  const key = [cwd, ...args].join('\0')
  if (answers.has(key)) return answers.get(key)
  const answer = await git(cwd, args)
  // Somebody else can have asked the same in the meantime.
  if (answer === null || answers.has(key)) return answer
  answers.set(key, answer)
  letters += key.length + answer.length
  for (const [oldest, text] of answers) {
    if (letters <= MOST_LETTERS) break
    answers.delete(oldest)
    letters -= oldest.length + text.length
  }
  return answer
}

/**
 * The repositories inside a folder, by their path from there. It looks three levels deep, so
 * client/project is found too, and never inside a repository or through a link.
 */
export async function reposIn(folder, levels = 3) {
  const entries = await readdir(folder, { withFileTypes: true }).catch(() => [])
  const folders = entries.filter((entry) => entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'node_modules')
  const found = await Promise.all(folders.map(async ({ name }) => {
    if (existsSync(join(folder, name, '.git'))) return [name]
    return levels > 1 ? (await reposIn(join(folder, name), levels - 1)).map((repo) => `${name}/${repo}`) : []
  }))
  return found.flat().sort()
}

/** Whether the folder is a Git repository itself. */
export const isRepository = (folder) => existsSync(join(folder, '.git'))

// ---- What's there now --------------------------------------------------------------------------

/** How many space-separated fields `git status` puts before the path of each kind of line. */
const FIELDS_BEFORE_PATH = { 1: 8, 2: 9, u: 10, '?': 1 }

/** The commit, the branch and the uncommitted files in what `git status` answers. */
export function readStatus(text) {
  const found = { head: null, branch: null, files: [] }
  const lines = text.split('\0')
  for (let i = 0; i < lines.length; i++) {
    const [kind, second, ...rest] = lines[i].split(' ')
    if (kind === '#') {
      const value = rest.join(' ')
      if (second === 'branch.oid' && value !== '(initial)') found.head = value
      if (second === 'branch.head' && value !== '(detached)') found.branch = value
    } else if (kind in FIELDS_BEFORE_PATH) {
      const path = lines[i].split(' ').slice(FIELDS_BEFORE_PATH[kind]).join(' ')
      // A rename has its old name in the next one.
      if (kind === '2') i++
      const isKnown = kind === '1' || kind === '2'
      const state = kind === '?' ? '?' : second
      // A path that ends in a slash is another repository inside this one.
      if (!path.endsWith('/')) found.files.push({ path, state, isNew: kind === '?', isConflict: kind === 'u', isStaged: isKnown && second[0] !== '.', isUnstaged: isKnown && second[1] !== '.' })
    }
  }
  return found
}

/** One look at a repository, or null when Git can't read it. */
export async function lookAt(folder, chosen = {}) {
  forgetMissing(folder)
  const [status, known] = await Promise.all([
    git(folder, ['status', '--porcelain=v2', '--branch', '--untracked-files=all', '-z']),
    readRepository(folder, chosen)
  ])
  if (status === null) return known?.isBare ? { ...known, files: [] } : null
  const now = readStatus(status)
  const repository = known ?? (await askRepository(folder, now, chosen))
  return repository && { ...repository, files: now.files.map((file) => ({ ...file, editedAt: lookAtFile(join(folder, file.path))?.mtimeMs ?? null })) }
}

/** The same as `readRepository`, from Git itself, for a repository that keeps its branches in another way. */
async function askRepository(folder, { branch, head }, chosen) {
  const fields = ['refname', 'objectname', 'symref', 'upstream', 'worktreepath', 'committerdate:unix']
  const [refs, urls] = await Promise.all([
    git(folder, ['for-each-ref', `--format=${fields.map((field) => `%(${field})`).join('%00')}`, 'refs/heads', 'refs/remotes']),
    git(folder, ['config', '--get-regexp', '^remote\\..*\\.url$'])
  ])
  if (refs === null) return null
  const tips = new Map()
  const branches = []
  for (const line of refs.split('\n').filter(Boolean)) {
    const [ref, id, target, upstream, worktree, date] = line.split('\0')
    tips.set(ref, target ? `ref: ${target}` : id)
    const name = ref.match(/^refs\/heads\/(.+)$/)?.[1]
    if (!name || (worktree && name !== branch)) continue
    const follows = upstream.match(/^refs\/remotes\/([^/]+)\/(.+)$/)
    branches.push({ name, head: id, date: Number(date) * 1000, upstream: follows && { remote: follows[1], name: follows[2], ref: upstream } })
  }
  const remotes = [...(urls ?? '').matchAll(/^remote\.(.*)\.url (.*)$/gm)].map(([, name, url]) => ({ name, url: url.trim() }))
  const remote = (remotes.find(({ name }) => name === chosen.remote) ?? remotes.find(({ name }) => name === 'origin') ?? remotes[0])?.name ?? null
  const tipOf = async (ref) => tips.get(ref) ?? null
  const pointer = tips.get(`refs/remotes/${remote}/HEAD`)?.match(/^ref: refs\/remotes\/[^/]+\/(.+)$/)?.[1]
  const usual = ['main', 'master', 'trunk', 'develop'].find((name) => tips.has(`refs/heads/${name}`) || tips.has(`refs/remotes/${remote}/${name}`))
  return { folder, isLinked: false, isBare: false, busy: null, branch, head, branches, worktrees: [], remotes, remote, tipOf, madeOn: async () => null, mainBranch: withoutRemote(chosen.base, remote) ?? pointer ?? usual ?? null }
}

// ---- What a branch is compared with ------------------------------------------------------------

/** The newest commit of a branch as the remote has it, or as it's here when there's no remote. */
async function tipOf(look, name) {
  const onRemote = look.remote && (await look.tipOf(`refs/remotes/${look.remote}/${name}`))
  return onRemote || look.branches.find((branch) => branch.name === name)?.head || (await look.tipOf(`refs/heads/${name}`))
}

/** The same in the original, for somebody's own copy of a repository. People call that remote upstream. */
export const tipInOriginal = async (look, name) => (look.remotes.some((remote) => remote.name === 'upstream') ? look.tipOf(`refs/remotes/upstream/${name}`) : null)

/** The newest commits of these branches, as far as this computer has them. A copy can be far behind its original. */
export async function tipsOf(look, names) {
  const tips = await Promise.all(names.filter(Boolean).flatMap((name) => [tipOf(look, name), tipInOriginal(look, name)]))
  return [...new Set(tips.filter(Boolean))]
}

/**
 * Where a branch is on the remote, when it's there. A branch made from origin/main follows that one,
 * which doesn't mean that it was pushed there.
 */
export async function pushedTo(look, { name, upstream }) {
  if (upstream && (upstream.name === name || upstream.name !== look.mainBranch)) {
    const head = await look.tipOf(upstream.ref)
    if (head) return { remote: upstream.remote, name: upstream.name, head }
  }
  const head = look.remote && (await look.tipOf(`refs/remotes/${look.remote}/${name}`))
  return head ? { remote: look.remote, name, head } : null
}

/** Where a commit left another one. Null when they have nothing in common. */
export const mergeBase = async (folder, a, b) => (a === b ? a : (await gitOnce(folder, ['merge-base', a, b]))?.trim() || null)

/**
 * The commit where some work left one of these others. In a repository with a develop branch, that can be
 * the one it came from, so the closest of them wins. Null when they have nothing in common.
 */
export async function startOf(folder, head, tips) {
  const bases = [...new Set((await Promise.all(tips.filter(Boolean).map((tip) => mergeBase(folder, tip, head)))).filter(Boolean))]
  if (bases.length < 2) return bases[0] ?? null
  return (await gitOnce(folder, ['merge-base', '--independent', ...bases]))?.split('\n')[0] || bases[0]
}

/** Where a pull request started. Null when this computer doesn't have the branch that it goes into. */
export async function startOfPull(look, head, { state, into, baseHead }) {
  const fromHere = async () => startOf(look.folder, head, await tipsOf(look, [into]))
  const fromGitHub = () => startOf(look.folder, head, [baseHead])
  // Once it's merged, that branch has its commits too, and only GitHub still knows where it started.
  return state === 'merged' ? ((await fromGitHub()) ?? fromHere()) : ((await fromHere()) ?? fromGitHub())
}

/** How many commits each of two commits has that the other one doesn't. Null when one isn't on this computer. */
export async function apart(folder, a, b) {
  if (a === b) return { onlyA: 0, onlyB: 0 }
  const counts = (await gitOnce(folder, ['rev-list', '--left-right', '--count', `${a}...${b}`]))?.trim().split('\t').map(Number)
  return counts ? { onlyA: counts[0], onlyB: counts[1] } : null
}

/** Which commits a repository has, by its folder. The ones that it doesn't have can come with the next fetch. */
const commitsHere = new Map()
function forgetMissing(folder) {
  const known = commitsHere.get(folder) ?? new Map()
  for (const [id, isHere] of known) if (!isHere) known.delete(id)
}

/**
 * Finds out which of these commits this computer has. That's one question for all of them: there are several
 * for each finished change, and after a while Git throws them away.
 * @returns {Promise<(id: string | null) => boolean>}
 */
export async function hasCommits(folder, ids) {
  const known = commitsHere.get(folder) ?? new Map()
  commitsHere.set(folder, known)
  const unknown = [...new Set(ids)].filter((id) => /^[0-9a-f]{40,64}$/.test(id) && !known.has(id))
  if (unknown.length) {
    const kinds = (await git(folder, ['cat-file', '--batch-check=%(objecttype)'], `${unknown.join('\n')}\n`))?.split('\n') ?? []
    unknown.forEach((id, index) => known.set(id, kinds[index] === 'commit'))
  }
  return (id) => known.get(id) ?? false
}

/** The most commits it lists for one branch. */
const MOST_COMMITS = 100
const notIn = (base) => (base ? [`^${base}`] : [])

async function commitsBetween(folder, base, head) {
  const format = '%H%x1f%an%x1f%ct%x1f%s%x1f%(trailers:key=Co-authored-by,valueonly,separator=%x1d)'
  // Some people want to see signatures or another encoding in their terminal. Here, that would only get in the way.
  const text = await gitOnce(folder, ['log', '-z', '--no-show-signature', '--encoding=UTF-8', `--max-count=${MOST_COMMITS}`, `--format=${format}`, head, ...notIn(base), '--'])
  return (text ?? '').split('\0').filter(Boolean).map((line) => {
    const [id, author, date, title, others] = line.split('\x1f')
    return { id, title, author, date: Number(date) * 1000, agents: agentsIn(others) }
  })
}

/** Agents usually sign their commits. It's the only trace of them that stays in a repository. */
const AGENTS = { Claude: /\bclaude\b|@anthropic\.com/i, Codex: /\bcodex\b|@openai\.com/i, Cursor: /\bcursor/i, Copilot: /\bcopilot\b/i, Gemini: /\bgemini\b/i }
const agentsIn = (trailers) => Object.keys(AGENTS).filter((name) => AGENTS[name].test(trailers ?? ''))

// ---- What changed ------------------------------------------------------------------------------

/** Differences as Git itself sees them, never through a program that someone set up to show them. */
const DIFF = ['--literal-pathspecs', 'diff', '--no-ext-diff', '--no-textconv', '--no-color', '--find-renames']

/**
 * What `git diff` compares. `from` is a commit or 'index', and `to` a commit, 'index', or null for the
 * files as they are on disk.
 */
const between = ({ from, to }) => (from === 'index' ? [] : to === 'index' ? ['--cached', from] : to ? [from, to] : [from])
const isFixed = ({ from, to }) => from !== 'index' && Boolean(to) && to !== 'index'

const NO_BLOB = /^0+$/

/** Reads what `git diff --raw --numstat -z` answers. */
export function readChanges(text) {
  const files = []
  const byPath = new Map()
  const parts = text.split('\0')
  for (let i = 0; i < parts.length; i++) {
    if (parts[i].startsWith(':')) {
      const [, , before, after, status] = parts[i].split(' ')
      const from = /^[RC]/.test(status) ? parts[++i] : null
      const path = parts[++i]
      // With conflicts, Git says so first and then what's different. `git status` already said it.
      if (status === 'U') continue
      const file = { path, from, status: status[0], added: 0, removed: 0, isBinary: false, before: NO_BLOB.test(before) ? null : before, after: NO_BLOB.test(after) ? null : after }
      files.push(file)
      byPath.set(path, file)
    } else if (parts[i]) {
      const [added, removed, name] = parts[i].split('\t')
      const path = name || parts[i + 2]
      if (!name) i += 2
      const file = byPath.get(path)
      if (!file) continue
      file.isBinary = added === '-'
      file.added = Number(added) || 0
      file.removed = Number(removed) || 0
    }
  }
  return files
}

/** The files that differ, without the ones Git doesn't know yet. Null when Git can't compare. */
export async function filesBetween(folder, range) {
  const ask = isFixed(range) ? gitOnce : git
  const text = await ask(folder, [...DIFF, '--raw', '--numstat', '-z', '--no-abbrev', ...between(range), '--'])
  return text === null ? null : readChanges(text)
}

/** The tree of a repository without files, to compare with when there's nothing older. */
export const emptyTree = async (folder) => (await gitOnce(folder, ['hash-object', '-t', 'tree', '--stdin']))?.trim() ?? null

/** What isn't committed changes without a commit, so this remembers what it looked like. */
const looseWork = new Map()

/**
 * Everything one branch changes. What isn't committed belongs to it while it's checked out, because
 * that's where an agent's work starts.
 *
 * A file can be back to how it was while a commit or the index still changes it. It stays in the list,
 * with `isUndone`, because the pull request will have it.
 */
export async function workOn(look, { base, head, isCheckedOut }) {
  const { folder } = look
  const loose = isCheckedOut ? look.files : []
  const from = base ?? (await emptyTree(folder))
  if (!from) return null
  const commits = head && head !== base ? await commitsBetween(folder, base, head) : []
  const others = commits.length < MOST_COMMITS ? null : await gitOnce(folder, ['rev-list', `--skip=${MOST_COMMITS}`, head, ...notIn(base), '--'])
  const inCommits = commits.length ? await filesBetween(folder, { from, to: head }) : []
  if (!inCommits) return null
  const work = { base: from, head, commits, otherCommits: others?.split('\n').filter(Boolean) ?? [], files: inCommits.map((file) => ({ ...file, isCommitted: true })) }
  if (loose.length) {
    const mark = JSON.stringify([from, head, loose, loose.map(({ path }) => sizeAndTime(join(folder, path)))])
    const known = looseWork.get(folder)
    const files = known?.mark === mark ? known.files : await withLoose(folder, from, inCommits, loose)
    if (!files) return null
    looseWork.set(folder, { mark, files })
    work.files = files.map((file) => ({ ...file }))
  }
  return work
}

async function withLoose(folder, from, inCommits, loose) {
  const onDisk = await filesBetween(folder, { from, to: null })
  if (!onDisk) return null
  const news = loose.filter(({ isNew }) => isNew).map(({ path }) => newFile(path))
  const files = [...onDisk, ...news]
  const isThere = new Set(files.map(({ path }) => path))
  for (const file of inCommits) if (!isThere.has(file.path) && !files.some(({ from: old }) => old === file.path)) files.push({ ...file, added: 0, removed: 0, isUndone: true })
  for (const file of files) isThere.add(file.path)
  for (const { path } of loose) if (!isThere.has(path)) files.push({ ...knownFile(path), isUndone: true })
  const committed = new Set(inCommits.map(({ path }) => path))
  const looseByPath = new Map(loose.map((file) => [file.path, file]))
  for (const file of files) {
    file.isCommitted = committed.has(file.path)
    file.isLoose = looseByPath.has(file.path)
    file.isConflict = looseByPath.get(file.path)?.isConflict ?? false
  }
  await countLines(folder, news)
  await markLoose(folder, files.filter((file) => !file.after && file.status !== 'D'))
  return files.sort(byPath)
}

export const byPath = (a, b) => (a.path < b.path ? -1 : 1)
const newFile = (path) => ({ path, from: null, status: 'A', added: 0, removed: 0, isBinary: false, before: null, after: null, isUntracked: true })
/** One that Git has something to say about, but no difference to show. */
const knownFile = (path) => ({ ...newFile(path), status: 'M', isUntracked: false })

/**
 * What isn't committed: what's ready for the next commit, what isn't, and what has conflicts. The same
 * file can be in the first two, with different changes.
 */
export async function looseFiles(look) {
  const { folder, head, files } = look
  const from = head ?? (await emptyTree(folder))
  const compare = (kind, range) => (files.some((file) => file[kind]) ? filesBetween(folder, range) : [])
  const [staged, unstaged, all] = await Promise.all([
    compare('isStaged', { from, to: 'index' }),
    compare('isUnstaged', { from: 'index', to: null }),
    compare('isConflict', { from, to: null })
  ])
  if (!staged || !unstaged || !all) return null
  const pathsOf = (kind) => files.filter((file) => file[kind]).map(({ path }) => path)
  const news = pathsOf('isNew').map(newFile)
  await countLines(folder, news)
  const withConflicts = new Set(pathsOf('isConflict'))
  // Against the index, Git compares these with both sides at once, and nobody can read that.
  const conflicts = [...withConflicts].map((path) => ({ ...(all.find((file) => file.path === path) ?? knownFile(path)), isConflict: true }))
  const found = { conflicts, staged, unstaged: [...unstaged.filter(({ path }) => !withConflicts.has(path)), ...news].sort(byPath) }
  const everything = Object.values(found).flat()
  await markLoose(folder, everything.filter((file) => !file.after && file.status !== 'D'))
  for (const file of everything) file.isLoose = true
  return found
}

/** Past these it stops reading files, and only says that they're there. */
const MOST_FILES_READ = 400
const MOST_BYTES_READ = 1024 * 1024

async function countLines(folder, files) {
  await Promise.all(files.map(async (file, index) => {
    const content = index < MOST_FILES_READ ? await readSmall(join(folder, file.path)) : null
    if (content === null) file.isLarge = true
    else if (isBinary(content)) file.isBinary = true
    else file.added = linesIn(content)
  }))
}

/** Gives every uncommitted file the ID that Git would give it, so committing it doesn't look like a change. */
async function markLoose(folder, files) {
  const readable = files.slice(0, MOST_FILES_READ).filter(({ path }) => !path.includes('\n') && lookAtFile(join(folder, path))?.isFile())
  const answer = readable.length ? await git(folder, ['hash-object', '--stdin-paths'], `${readable.map(({ path }) => path).join('\n')}\n`) : ''
  const ids = answer?.trim().split('\n') ?? []
  if (ids.length === readable.length) readable.forEach((file, i) => (file.after = ids[i]))
  for (const file of files) file.after ??= sizeAndTime(join(folder, file.path))
}

/** What's at a path, and never what a link there points to. That can be anywhere on the computer. */
const lookAtFile = (path) => lstatSync(path, { throwIfNoEntry: false })

function sizeAndTime(path) {
  const found = lookAtFile(path)
  return found ? `${found.size}-${found.mtimeMs}` : 'gone'
}

/** What a file says, or null when it's too much. For Git, what a link says is where it points to. */
async function readSmall(path) {
  try {
    const found = await lstat(path)
    if (found.isSymbolicLink()) return Buffer.from(await readlink(path))
    if (!found.isFile()) return Buffer.alloc(0)
    return found.size > MOST_BYTES_READ ? null : await readFile(path)
  } catch {
    // Deleted meanwhile.
    return Buffer.alloc(0)
  }
}

const isBinary = (content) => content.subarray(0, 8000).includes(0)

function linesIn(content) {
  if (!content.length) return 0
  let lines = content.at(-1) === 10 ? 0 : 1
  for (const byte of content) if (byte === 10) lines++
  return lines
}

/** Orca carries at most a megabyte from the worker to a page, and the text gets longer on the way. */
const MOST_PATCH_BYTES = 900_000
const isTooMuch = (text) => text.length > MOST_PATCH_BYTES || Buffer.byteLength(JSON.stringify(text)) > MOST_PATCH_BYTES

/**
 * What changed in one file, as a patch.
 * @param {number} context How many unchanged lines it shows around each change.
 * @returns {Promise<{ text: string, isTooLarge?: boolean, isBinary?: boolean, isMissing?: boolean }>}
 */
export async function patchOf(folder, range, file, context = 3) {
  if (file.isUntracked) return patchOfNewFile(folder, file)
  const paths = file.from ? [file.from, file.path] : [file.path]
  const ask = isFixed(range) ? gitOnce : git
  const text = await ask(folder, [...DIFF, `--unified=${context}`, ...between(range), '--', ...paths])
  if (text === null) return { text: '', isMissing: true }
  return isTooMuch(text) ? { text: '', isTooLarge: true } : { text }
}

/** Git only compares files that it knows, so a new one is written out by hand. */
async function patchOfNewFile(folder, { path }) {
  const content = await readSmall(join(folder, path))
  if (content === null) return { text: '', isTooLarge: true }
  if (isBinary(content)) return { text: '', isBinary: true }
  const lines = content.toString('utf8').split('\n')
  const endsWithNewLine = lines.at(-1) === ''
  if (endsWithNewLine) lines.pop()
  if (!lines.length) return { text: '' }
  const end = endsWithNewLine ? '' : '\\ No newline at end of file\n'
  const text = `@@ -0,0 +1,${lines.length} @@\n${lines.map((line) => `+${line}\n`).join('')}${end}`
  return isTooMuch(text) ? { text: '', isTooLarge: true } : { text }
}
