// What the Adversarial Collab plugin knows about the work in a project. It keeps one file for each
// task, outside every project. This only reads them, and expects nothing: that plugin can change.
import { createHash } from 'node:crypto'
import { readdir, readFile, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { isMoved } from './disk.mjs'
import { isInside, wayTo } from './paths.mjs'

export const runsFolder = () => join(homedir(), '.adversarial-collab', 'runs')

const NAMES = { claude: 'Claude', codex: 'Codex' }
const text = (value) => (typeof value === 'string' ? value : null)

/** Every task, or only the ones that this says yes to, the newest first. Plans change no files, so they don't count. */
export async function runsWhere(isIts = () => true, from = runsFolder()) {
  const ids = await readdir(from).catch(() => [])
  const runs = await Promise.all(ids.map((id) => readRun(join(from, id, 'run.json'))))
  return runs.filter((run) => run && isIts(run)).sort((a, b) => b.createdAt - a.createdAt)
}

/** What each file said the last time. They have whole conversations in them, and most tasks are long over. */
const known = new Map()
async function readRun(file) {
  const { ino, size, mtimeMs } = await stat(file).catch(() => ({}))
  const mark = `${ino} ${size} ${mtimeMs}`
  if (known.get(file)?.mark !== mark) {
    const run = readText(await readFile(file, 'utf8').catch(() => ''), mtimeMs)
    if (run) run.folder = await realFolder(run.folder)
    known.set(file, { mark, run })
  }
  return known.get(file).run
}

/** Somebody can have opened a folder through a link. When it's gone, what's still there above it says where it was. */
async function realFolder(folder) {
  const [real, above] = [await realpath(folder).catch(() => null), dirname(folder)]
  return real ?? (above === folder ? folder : join(await realFolder(above), basename(folder)))
}

function readText(said, mtimeMs) {
  try {
    const run = JSON.parse(said)
    const folder = text(run.workspace)
    if (!folder || !isAbsolute(folder) || run.goal === 'plan') return null
    const rounds = (run.rounds ?? []).map((round) => ({ number: round.number, result: text(round.result), commits: commitsOf(run, round) }))
    return {
      id: text(run.id),
      title: text(run.title) ?? 'A task without a name',
      folder: resolve(folder),
      status: text(run.status),
      createdAt: Number(run.createdAt) || 0,
      updatedAt: mtimeMs,
      lead: NAMES[run.lead?.agent] ?? null,
      /** Orca's ID of the lead's chat. */
      chat: text(run.lead?.sessionId),
      reviewers: (run.reviewers ?? []).map(({ agent, name }) => NAMES[agent] ?? text(name) ?? 'A reviewer'),
      maxRounds: Number(run.maxRounds) || null,
      rounds,
      start: run.start ?? null,
      /** The person wanted the work on the branch that was already there, so it isn't all of that branch. */
      staysOnBranch: run.goal === 'current-branch'
    }
  } catch {
    // Being written right now, or from a version that nobody here knows.
    return null
  }
}

/** The commits that a round was about. Up to version 1.1 there was only one, in the round itself. */
function commitsOf(run, { commits, target, branch, base }) {
  const all = Array.isArray(commits) ? commits : [{ repo: '', id: target, branch, base }]
  return all
    .filter((commit) => text(commit?.id) && text(commit?.branch))
    .map((commit) => ({ repo: text(commit.repo) ?? '', id: commit.id, branch: commit.branch, base: text(commit.base) }))
}

/** The round that got the approval. Only its commits are approved, whatever other rounds were about. */
export const approvedRound = (run) => (run.status === 'approved' ? run.rounds.findLast(({ result }) => result === 'approved') : undefined)

/** After this long without a word, nobody is working on a task anymore, whatever its file says. */
const STILL_RUNNING_MS = 12 * 60 * 60_000
const isUnfinished = (run) => ['starting', 'running'].includes(run?.status)
export const isRunning = (run, now = Date.now()) => isUnfinished(run) && now - run.updatedAt < STILL_RUNNING_MS

/** A task whose folder is gone. Its chats went with that, so nobody goes on with it, whatever its file says. */
export const withoutFolder = (run) => (isUnfinished(run) ? { ...run, status: 'failed' } : run)

/** Whether a task says anything about some work, after these rounds. Its chats can be gone before a reviewer said something. */
export const hasWord = ({ run, rounds }, now) => isRunning(run, now) || run.status === 'needs-human' || rounds.some(({ result }) => result)

/** What each repository was like when the task started, by its path in the folder of the task. Null when nobody could read it. */
const startsOf = ({ start }) => start?.repos ?? (start ? { '': start } : {})

/** Every repository that a task says something about, by its path in the folder of the task. */
export const reposOf = (run) => [...new Set([...Object.keys(startsOf(run)), ...run.rounds.flatMap(({ commits }) => commits.map(({ repo }) => repo))])]

/**
 * What isn't as it was when the task started, in the folder where it runs. That's most likely the task's
 * work, but somebody else can work in the same folder.
 */
export function changedSince(run, pieces) {
  if (!run.start) return []
  const starts = startsOf(run)
  return pieces.filter((piece) => {
    if (!piece.isCheckedOut || !isInside(piece.folder, run.folder)) return false
    const start = starts[wayTo(piece.folder, run.folder)]
    if (start === null) return false
    // One that wasn't there is new.
    if (!start) return !piece.isEmpty
    return piece.head !== start.head || piece.branch !== (start.branch ?? piece.branch) || piece.uncommitted > earlierIn(piece, run).length
  })
}

/** What `git status` says about the files that were there before a task, see `filesFromBefore`. */
export const earlierIn = ({ earlier }, run) => earlier[run?.id] ?? []

/** What a task put on main is worth seeing for as long as a branch would be. */
const STILL_FRESH_MS = 30 * 24 * 60 * 60_000

/**
 * What belongs to a task that stays on its branch, in each repository: everything since it started. Once
 * it's over, `until` is the last commit that it was about.
 */
export function spansOf(run, now = Date.now()) {
  if (!run.staysOnBranch || now - run.updatedAt > STILL_FRESH_MS) return []
  const span = (repo, branch, base, until) => ({ task: run.id, at: run.createdAt, folder: join(run.folder, repo), branch, base, until })
  if (!isRunning(run, now)) return (run.rounds.at(-1)?.commits ?? []).filter(({ base }) => base).map(({ repo, branch, base, id }) => span(repo, branch, base, id))
  return Object.entries(startsOf(run)).filter(([, start]) => start?.head && start.branch).map(([repo, { branch, head }]) => span(repo, branch, head, null))
}

/**
 * The files in one checkout that somebody had already changed before a task started, and that are still the
 * same, by the ID of each task that runs there. They're not part of it.
 */
export async function filesFromBefore(runs, { folder, identity, files }) {
  const befores = runs.filter((run) => isInside(folder, run.folder)).map((run) => [run.id, startsOf(run)[wayTo(folder, run.folder)]?.changes ?? {}])
  const known = files.filter(({ path }) => befores.some(([, before]) => typeof before[path] === 'string'))
  const marks = await Promise.all(known.map(async (file) => [file, `${file.state} ${await contentMark({ folder, identity }, file.path)}`]))
  return Object.fromEntries(befores.map(([id, before]) => [id, marks.filter(([{ path }, mark]) => before[path] === mark).map(([file]) => file)]))
}

/** A larger file only has its size and time in the other plugin's mark. */
const MOST_BYTES_MARKED = 20_000_000
/**
 * The same mark that the other plugin makes. That one reads through links, but nobody has to read what's outside
 * of the checkout for this.
 */
async function contentMark(at, path) {
  if (isMoved(at)) return null
  try {
    const [file, folder] = await Promise.all([realpath(join(at.folder, path)), realpath(at.folder)])
    if (!isInside(file, folder)) return null
    const { size, mtimeMs } = await stat(file)
    return size > MOST_BYTES_MARKED ? `${size}-${mtimeMs}` : createHash('sha1').update(await readFile(file)).digest('hex')
  } catch {
    return ''
  }
}
