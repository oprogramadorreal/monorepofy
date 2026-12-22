// What the Adversarial Collab plugin knows about the work in a project. It keeps one file for each
// task, outside every project. This only reads them, and expects nothing: that plugin can change.
import { createHash } from 'node:crypto'
import { readdir, readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { isInside } from './paths.mjs'

export const runsFolder = () => join(homedir(), '.adversarial-collab', 'runs')

const NAMES = { claude: 'Claude', codex: 'Codex' }
const text = (value) => (typeof value === 'string' ? value : null)

/** Every task in one of these folders, the newest first. Plans change no files, so they don't count. */
export async function runsIn(folders, from = runsFolder()) {
  const ids = await readdir(from).catch(() => [])
  const runs = await Promise.all(ids.map((id) => readRun(join(from, id, 'run.json'))))
  return runs
    .filter((run) => run && folders.some((folder) => isInside(run.folder, folder)))
    .sort((a, b) => b.createdAt - a.createdAt)
}

async function readRun(file) {
  try {
    const [said, { mtimeMs }] = await Promise.all([readFile(file, 'utf8'), stat(file)])
    const run = JSON.parse(said)
    const folder = text(run.workspace)
    if (!folder || run.goal === 'plan') return null
    const rounds = (run.rounds ?? []).map((round) => ({ number: round.number, result: text(round.result), commits: commitsOf(run, round) }))
    return {
      id: text(run.id),
      title: text(run.title) ?? 'A task without a name',
      folder,
      status: text(run.status),
      createdAt: Number(run.createdAt) || 0,
      updatedAt: mtimeMs,
      lead: NAMES[run.lead?.agent] ?? null,
      reviewers: (run.reviewers ?? []).map(({ agent, name }) => NAMES[agent] ?? text(name) ?? 'A reviewer'),
      maxRounds: Number(run.maxRounds) || null,
      rounds,
      start: run.start ?? null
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

/**
 * The files in one repository that somebody had already changed before the task started, and that are
 * still the same. They're not part of it.
 */
export async function filesFromBefore(run, repo, folder, files) {
  const start = repo ? run.start?.repos?.[repo] : run.start
  const before = start?.changes ?? {}
  const same = await Promise.all(files.map(async ({ path, state }) => (path in before && before[path] === `${state} ${await contentMark(join(folder, path))}` ? path : null)))
  return same.filter(Boolean)
}

/** The same mark that the other plugin makes. A very large file gets another kind there, so it never matches. */
async function contentMark(file) {
  try {
    return createHash('sha1').update(await readFile(file)).digest('hex')
  } catch {
    return ''
  }
}
