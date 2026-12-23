// Everything that changes a repository is in this file. It gets what's new from a remote, moves a branch forward to
// that, or goes to another branch, and only when a person presses a button in the panel. Agents have no tool for it.
//
// Nothing in here merges, rebases, stashes, resets, forces, pushes or deletes. When there's a doubt, a repository stays
// as it is, and the answer says why.
import { setTimeout as sleep } from 'node:timers/promises'
import { apart } from './git.mjs'
import { keyOf } from './paths.mjs'
import { fetchedIn } from './repository.mjs'
import { act, atMost, run } from './run.mjs'
import { nameOf, pullOf, standingNow, switchOf, UNREADABLE } from './standing.mjs'

/**
 * What became of one repository: it's `done`, it was the `same` already, it `stays` as it is, or it `failed`. With
 * `unsure`, Git stopped somewhere in between, and somebody has to look. `trouble` is what went wrong after it was done.
 * @typedef {{ state: 'done' | 'same' | 'stays' | 'failed' | 'unsure', text: string, trouble?: string }} Result
 */
const say = (state, text) => ({ state, text })
export const CHANGED = say('stays', 'It changed after the panel showed it. Look at it, and press once more.')
const unreadable = say('failed', UNREADABLE)

const plural = (count, one) => `${count.toLocaleString('en-US')} ${count === 1 ? one : `${one}s`}`

// ---- What Git says about problems --------------------------------------------------------------

const PROBLEMS = [
  [/could not read (Username|Password)|Authentication failed|user interactivity has been disabled|terminal prompts disabled/i, ({ remote }) => `Git needs a sign-in for ${remote}. Run git fetch in it once, in a terminal.`],
  [/Host key verification failed/i, ({ remote }) => `Nobody confirmed the server of ${remote} yet. Run git fetch in it once, in a terminal.`],
  [/Permission denied \(|Permission to .* denied|The requested URL returned error: 403/i, ({ remote }) => `${remote} didn't let you in.`],
  [/Repository not found|repository '.*' not found|does not appear to be a git repository|does not exist or you do not have|returned error: 404/i, ({ remote }) => `${remote} isn't there, or you have no access to it.`],
  [/Could not resolve host|Failed to connect|Connection (timed out|refused|reset|closed)|Network is unreachable|Operation timed out|unable to access/i, ({ remote }) => `Can't reach ${remote}. Are you online?`],
  [/already (?:checked out|used by worktree) at '(.+)'/, (_, [, folder]) => `That branch is checked out in another folder, ${folder}.`],
  [/Not possible to fast-forward|Diverging branches/i, () => 'It has commits of its own by now.'],
  [/\.lock': File exists|Another git process/i, () => 'Another Git is busy in it. Try again in a moment.'],
  [/unknown option|usage: git/i, () => 'That needs a newer Git. Update yours.']
]

/** The names of the files that Git doesn't want to overwrite. */
const inTheWay = (text) => text.match(/would be overwritten by (?:merge|checkout):\n((?:[ \t]+.+\n?)+)/)?.[1].split('\n').map((line) => line.trim()).filter(Boolean)

/** Why Git didn't do something, in plain words. What nobody here knows is as Git says it, but never with a password. */
function whyNot({ error, stderr }, about = {}) {
  if (error.code === 'ENOENT') return "Can't find Git on this computer."
  if (error.code === 'STILL_RUNNING') return 'Git is still busy with it after 10 minutes. Look at it in a terminal.'
  if (error.killed) return 'It took more than 10 minutes.'
  const files = inTheWay(stderr)
  if (files) return `${files.slice(0, 3).join(', ')}${files.length > 3 ? ` and ${files.length - 3} more` : ''} would be overwritten. Move ${files.length > 1 ? 'them' : 'it'} away or commit ${files.length > 1 ? 'them' : 'it'} first.`
  for (const [pattern, words] of PROBLEMS) {
    const found = stderr.match(pattern)
    if (found) return words(about, found)
  }
  const said = stderr.split('\n').filter((line) => /^(fatal|error|remote):/i.test(line)).map((line) => line.replace(/^(fatal|error|remote):\s*/i, '').trim()).filter(Boolean)
  return `Git said: ${(said[0] ?? (stderr.trim().split('\n').at(-1) || error.message)).replace(/\/\/[^/@\s]*@/g, '//').slice(0, 300)}`
}

/** Somebody else can be in the same place at the same moment, like Orca. That's over soon, and Git changed nothing yet. */
async function patiently(isBusy, args, how) {
  for (let tries = 1; ; tries++) {
    const answer = await act(args, how)
    if (!answer.error || tries > 3 || !isBusy.test(answer.stderr)) return answer
    await sleep(300 * tries)
  }
}
const IN_USE = /index\.lock': File exists/
/** Two fetches at the same time get the same thing, and only one can write it down. */
const IN_USE_TO_FETCH = /cannot lock ref|incorrect old value|\.lock': File exists/

// ---- Getting what's new ------------------------------------------------------------------------

/** A setting that only writes down what a remote has. Others can replace branches and tags of the person. */
const isSafe = (spec) => /^\+?[^:]+:refs\/remotes\/./.test(spec)
/** These only leave something out. */
const isLess = (spec) => spec.startsWith('^')

/**
 * Gets what's new on a remote, and deletes nothing: not what's gone there, and no tags. That's also when the person's
 * settings say something else, because they aren't there to see it.
 * @param {string} [branch] One that has to be there. The settings can leave it out, like in a clone of a single branch.
 * @returns {Promise<Result | null>} What went wrong.
 */
async function fetchFrom(folder, remote, branch) {
  const { stdout } = await run('git', ['config', '-z', '--get-regexp', '^(remote\\..*\\.fetch|core\\.sshcommand)$'], { cwd: folder })
  const settings = stdout.split('\0').filter(Boolean).map((item) => [item.split('\n', 1)[0], item.slice(item.indexOf('\n') + 1)])
  const specs = settings.filter(([name]) => name === `remote.${remote}.fetch`).map(([, spec]) => spec)
  if (remote.startsWith('-') || !specs.some(isSafe)) return say('stays', `Git has no safe place for what's on ${remote}. See remote.${remote}.fetch in its settings.`)
  // Without somebody to answer, a question about a key would wait forever.
  const hasOwnSsh = process.env.GIT_SSH || process.env.GIT_SSH_COMMAND || settings.some(([name]) => name === 'core.sshcommand')
  const answer = await patiently(IN_USE_TO_FETCH, [
    'fetch', '-q', '--no-prune', '--no-prune-tags', '--no-recurse-submodules', '--refmap=', '--end-of-options', remote,
    ...specs.filter((spec) => isSafe(spec) || isLess(spec)), ...(branch ? [`+refs/heads/${branch}:refs/remotes/${remote}/${branch}`] : [])
  ], {
    cwd: folder,
    canStop: true,
    settings: { 'maintenance.auto': 'false', 'gc.auto': '0' },
    more: hasOwnSsh ? {} : { GIT_SSH_COMMAND: 'ssh -o BatchMode=yes' }
  })
  if (!answer.error) return null
  return branch && /couldn't find remote ref/i.test(answer.stderr) ? say('stays', `${remote}/${branch} isn't there anymore.`) : say('failed', whyNot(answer, { remote }))
}

/** @returns {Promise<Result>} */
export async function fetchOne({ folder, remote, remotes, follows, isUnreadable }) {
  if (isUnreadable) return unreadable
  const wanted = [...new Set([remote, follows?.remote])].filter((name) => remotes.includes(name))
  if (!wanted.length) return say('same', 'It has no remote.')
  for (const name of wanted) {
    const problem = await fetchFrom(folder, name)
    if (problem) return problem
  }
  return say('done', '')
}

// ---- Moving a branch forward -------------------------------------------------------------------

/**
 * Gets what's new for the branch that's checked out, and moves it there when it has nothing of its own.
 * @param {object} repo As the project has it.
 * @param {object} seen What the person saw, see `standingOf`.
 * @param {{ isOne?: boolean }} [how] See `pullOf`.
 * @returns {Promise<Result>}
 */
export async function pullOne(repo, seen, { isOne = false } = {}) {
  const early = pullOf({ ...seen, ahead: 0, behind: 1, changed: 0 })
  if (early.state !== 'ready') return early
  const { branch, follows } = seen
  const problem = await fetchFrom(seen.folder, follows.remote, follows.name)
  if (problem) return problem
  // What's written down here about the remote can be old, and nothing moves because of that. This is from right now, and
  // it has to be in both places: another fetch can have written down something else in the first one meanwhile.
  const fetched = (await fetchedIn(seen.folder)).get(follows.name)
  const now = await standingNow(repo)
  if (!now) return unreadable
  if (now.mark !== seen.mark) return CHANGED
  const target = fetched && (await now.look.tipOf(`refs/remotes/${follows.remote}/${follows.name}`)) === fetched ? fetched : null
  const way = target && (await apart(now.folder, now.head, target))
  const verdict = pullOf({ ...now, ahead: way?.onlyA ?? null, behind: way?.onlyB ?? null }, { isOne })
  if (verdict.state !== 'ready') return verdict
  const answer = await patiently(IN_USE, ['merge', '-q', '--ff-only', '--no-squash', '--no-autostash', '--no-overwrite-ignore', target], {
    cwd: now.folder,
    // These could make something else out of it, like a merge commit.
    settings: { [`branch.${branch}.mergeOptions`]: '' },
    more: { GIT_REFLOG_ACTION: 'pull' }
  })
  return outcome(repo, now, answer, { branch, head: target }, plural(way.onlyB, 'new commit'))
}

// ---- Going to another branch -------------------------------------------------------------------

/**
 * Checks out another branch. When only a remote has it, this makes one here that follows it.
 * @param {object} repo As the project has it.
 * @param {object} seen What the person saw, see `standingOf`.
 * @param {{ to: string, remote?: string | null, isSure?: boolean }} how With `remote`, it's that one's branch.
 * @returns {Promise<Result>}
 */
export async function switchOne(repo, seen, { to, remote = null, isSure = false }) {
  const now = await standingNow(repo)
  if (!now) return unreadable
  if (now.mark !== seen.mark) return CHANGED
  const verdict = switchOf(now, to, { isSure })
  if (verdict.state !== 'ready') return verdict
  // Git would take it for one of its options.
  if (to.startsWith('-')) return say('stays', `${to} isn't a name that Git can check out safely.`)
  const isHere = now.names.includes(to)
  const from = isHere ? null : { remote: remote ?? now.remote, name: to }
  const ref = from?.remote && `refs/remotes/${from.remote}/${to}`
  const head = await now.look.tipOf(isHere ? `refs/heads/${to}` : ref)
  if (!head) return say('stays', `There's no ${to} in it.`)
  const answer = await patiently(IN_USE, ['switch', '-q', '--no-guess', '--no-overwrite-ignore', ...(isHere ? [to] : ['--track', '-c', to, ref])], { cwd: now.folder })
  return outcome(repo, now, answer, { branch: to, head }, now.branch ? `${now.branch} → ${to}` : `On ${to} now`)
}

/** Looks at what's there after Git is done, because Git can say yes and leave something behind, or no and be there. */
async function outcome(repo, before, answer, { branch, head }, text) {
  if (answer.error?.code === 'STILL_RUNNING') return say('unsure', whyNot(answer))
  const after = await standingNow(repo)
  const why = answer.error && whyNot(answer)
  if (!after) return say('unsure', [why, UNREADABLE].filter(Boolean).join(' '))
  const isAt = (place) => after.branch === place.branch && after.head === place.head && !after.busy
  const hasSameFiles = after.files.join('\n') === before.files.join('\n')
  if (isAt({ branch, head })) {
    if (!hasSameFiles) return say('unsure', `${text}, but some files aren't as Git has them. Another program can have had them open. Look at it in Source Control.`)
    // Git leaves a repository inside of this one where it is, also when this one wants another commit of it now.
    const left = after.inners.filter((path) => !before.inners.includes(path))
    const trouble = why ?? (left.length ? `${left.join(', ')} ${left.length > 1 ? 'are repositories' : 'is a repository'} inside of it, and still at another commit. Run git submodule update in it.` : null)
    return { ...say('done', text), ...(trouble && { trouble }) }
  }
  if (isAt(before) && hasSameFiles) return say('failed', why ?? 'Git said that it worked, but nothing moved.')
  return say('unsure', `It isn't as it was, and not as it should be. Look at it in Source Control.${why ? ` ${why}` : ''}`)
}

// ---- Many of them ------------------------------------------------------------------------------

/** More than these at once is a lot for one server. */
const inTurn = atMost(6)
/** The last thing that somebody started in each repository. Two projects can have the same one, and it's one after the other. */
const lines = new Map()
function inLine(gitFolder, work) {
  const key = keyOf(gitFolder)
  const mine = (lines.get(key) ?? Promise.resolve()).then(work)
  const over = mine.catch(() => {}).finally(() => lines.get(key) === over && lines.delete(key))
  lines.set(key, over)
  return mine
}

/** How often to say that it's still going on. Orca ends a worker that says nothing for some minutes. */
const STILL_HERE_MS = 60_000

/**
 * Does something in several repositories, a few at a time.
 * @param {string} kind What it is: fetch, pull or switch.
 * @param {{ repo: string, gitFolder: string, work: () => Promise<Result> }[]} items
 * @param {(job: Job) => void} tell Hears about every step.
 * @param {() => Promise<unknown>} [last] What belongs to it once Git is done with all of them.
 * @typedef {{ kind: string, at: number, total: number, doing: string[], results: (Result & { repo: string })[], isRunning: boolean, isStopping: boolean, isEnding: boolean, endedAt: number | null, stop: () => void, ended: Promise<void> }} Job
 * @returns {Job} With `stop`, the ones that nobody started yet stay as they are. The others get to their end: Git doesn't
 *   clean up when somebody ends it on Windows.
 */
export function startJob(kind, items, tell, last = async () => {}) {
  const job = { kind, at: Date.now(), total: items.length, doing: [], results: [], isRunning: true, isStopping: false, isEnding: false, endedAt: null, stop: () => void (job.isStopping = true) }
  const one = ({ repo, gitFolder, work }) => inTurn(() => inLine(gitFolder, async () => {
    if (job.isStopping) return job.results.push({ repo, state: 'stopped', text: '' })
    job.doing.push(repo)
    tell(job)
    const result = await work().catch(({ message }) => say('unsure', message))
    job.doing = job.doing.filter((name) => name !== repo)
    job.results.push({ repo, ...result })
    tell(job)
  }))
  const reminder = setInterval(() => tell(job), STILL_HERE_MS)
  job.ended = Promise.all(items.map(one)).then(async () => {
    job.isEnding = true
    tell(job)
    await last().catch(() => {})
    clearInterval(reminder)
    Object.assign(job, { isRunning: false, endedAt: Date.now() })
    tell(job)
  })
  return job
}
