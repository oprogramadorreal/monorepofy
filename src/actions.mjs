// Everything that changes a repository is in this file. It gets what's new from a remote, moves a branch forward to
// that, goes to another branch, or gets the commits of a pull request for a review. All of it only happens when a person
// presses a button in the panel. Agents have no tool for it.
//
// Nothing in here merges, rebases, stashes, resets, forces, pushes or deletes. When there's a doubt, a repository stays
// as it is, and the answer says why.
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { apart } from './git.mjs'
import { keyOf } from './paths.mjs'
import { fetchedIn, gitFolders } from './repository.mjs'
import { act, atMost, run } from './run.mjs'
import { pullOf, standingNow, switchOf, UNREADABLE } from './standing.mjs'

/**
 * What became of one repository: it's `done`, it was the `same` already, it's `alone` without a branch on a remote, it
 * `stays` as it is, or it `failed`. With `unsure`, Git stopped somewhere in between, and somebody has to look. `trouble`
 * is what went wrong after it was done. `brought` is there when a pull moved the branch, also when something else went
 * wrong then.
 * @typedef {{ state: 'done' | 'same' | 'alone' | 'stays' | 'failed' | 'unsure', text: string, trouble?: string, brought?: Brought }} Result
 *
 * The commits that a pull brought to a branch: everything after `from`, up to `to`. They stay the same ones, whatever
 * happens in the repository later. `identity` says whether it's still that repository, see `isMoved`.
 * @typedef {{ folder: string, identity: string | null, branch: string, from: string, to: string, commits: number }} Brought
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
  [/index\.lock': File exists/i, () => 'Another Git is busy in it. Try again in a moment. When no other Git is running, delete index.lock in its .git folder.'],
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

/** How often to try when somebody else is in the same place at the same moment, like Orca. That's over soon. */
const MOST_TRIES = 4
const soon = (tries) => sleep(300 * tries)

// ---- Getting what's new ------------------------------------------------------------------------

/** A setting that only writes down what a remote has. Others can replace branches and tags of the person. */
const isSafe = (spec) => /^\+?[^:]+:refs\/remotes\/./.test(spec)
/** These only leave something out. */
const isLess = (spec) => spec.startsWith('^')

/** What Git's settings say about remotes and branches in a folder, from all the places where there can be some. */
async function settingsIn(folder) {
  const { stdout } = await run('git', ['config', '-z', '--get-regexp', '^(remote\\..*\\.(fetch|url)|branch\\..*\\.(remote|merge)|core\\.sshcommand)$'], { cwd: folder })
  const all = stdout.split('\0').filter(Boolean).map((item) => [item.split('\n', 1)[0], item.slice(item.indexOf('\n') + 1)])
  return (wanted) => all.filter(([name]) => name === wanted).map(([, value]) => value)
}

function howToFetch(folder, settings) {
  // Without somebody to answer, a question about a key would wait forever.
  const hasOwnSsh = process.env.GIT_SSH || process.env.GIT_SSH_COMMAND || settings('core.sshcommand').length > 0
  return { cwd: folder, canStop: true, settings: { 'maintenance.auto': 'false', 'gc.auto': '0' }, more: hasOwnSsh ? {} : { GIT_SSH_COMMAND: 'ssh -o BatchMode=yes' } }
}

/**
 * Gets what's new on a remote, and deletes nothing: not what's gone there, and no tags. That's also when the person's
 * settings say something else, because they aren't there to see it.
 * @param {string} [branch] One that has to be there. The settings can leave it out, like in a clone of a single branch.
 * @returns {Promise<Result | null>} What went wrong.
 */
async function fetchFrom(folder, remote, settings, branch) {
  const specs = settings(`remote.${remote}.fetch`)
  if (remote.startsWith('-') || !specs.some(isSafe)) return say('stays', `Git has no safe place for what's on ${remote}. See remote.${remote}.fetch in its settings.`)
  const args = [
    'fetch', '-q', '--no-prune', '--no-prune-tags', '--no-recurse-submodules', '--refmap=', '--end-of-options', remote,
    ...specs.filter((spec) => isSafe(spec) || isLess(spec)), ...(branch ? [`+refs/heads/${branch}:refs/remotes/${remote}/${branch}`] : [])
  ]
  const how = howToFetch(folder, settings)
  for (let tries = 1; ; tries++) {
    const answer = await act(args, how)
    if (!answer.error) return null
    // Two fetches at the same time get the same thing, and only one can write it down.
    if (tries < MOST_TRIES && /cannot lock ref|incorrect old value|\.lock': File exists/.test(answer.stderr)) await soon(tries)
    else return branch && /couldn't find remote ref/i.test(answer.stderr) ? say('stays', `${remote}/${branch} isn't there anymore.`) : say('failed', whyNot(answer, { remote }))
  }
}

/** @returns {Promise<Result>} */
export async function fetchOne({ folder, remote, remotes, follows, isUnreadable }) {
  if (isUnreadable) return unreadable
  const wanted = [...new Set([remote, follows?.remote])].filter((name) => remotes.includes(name))
  if (!wanted.length) return say('alone', 'It has no remote.')
  const settings = await settingsIn(folder)
  for (const name of wanted) {
    const problem = await fetchFrom(folder, name, settings)
    if (problem) return problem
  }
  return say('done', '')
}

/**
 * Gets the commits of a pull request, so that an agent can read them. It leaves no trace that anybody would see: no
 * branch, no tag, nothing about the remote, and no file. After some weeks, Git throws them away again.
 * @param {{ folder: string, gitFolder: string, remote: string }} at The repository that the pull request is in, and which
 *   of its remotes that is.
 * @param {{ number: number, head: string, into: string, baseHead: string }} pull Which commits it's about.
 * @returns {Promise<Result & { start?: string }>} When it's `done`, the pull request is everything after the commit `start`.
 */
export const bringPull = ({ folder, gitFolder, remote }, { number, head, into, baseHead }) => inTurn(() => inLine(gitFolder, async () => {
  const hasBoth = async () => {
    const { stdout } = await run('git', ['cat-file', '--batch-check=%(objecttype)'], { cwd: folder, input: `${head}\n${baseHead}\n` })
    return stdout.trim().split('\n').every((type) => type === 'commit')
  }
  if (!(await hasBoth())) {
    const how = howToFetch(folder, await settingsIn(folder))
    const args = ['fetch', '-q', '--no-tags', '--no-prune', '--no-prune-tags', '--no-recurse-submodules', '--no-write-fetch-head', '--refmap=', '--end-of-options', remote, `refs/pull/${number}/head`, `refs/heads/${into}`]
    for (let tries = 1; ; tries++) {
      const answer = await act(args, how)
      if (!answer.error) break
      if (tries < MOST_TRIES && /\.lock': File exists/.test(answer.stderr)) await soon(tries)
      else return say('failed', whyNot(answer, { remote }))
    }
    if (!(await hasBoth())) return say('failed', 'Somebody pushed to it at the same moment. Try again.')
  }
  const { stdout } = await run('git', ['merge-base', baseHead, head], { cwd: folder })
  const start = stdout.trim()
  return start ? { ...say('done', ''), start } : say('failed', `Git can't tell what's new in it, because not all of its history is here. Run git fetch --unshallow in it once.`)
}))

// ---- Moving it ---------------------------------------------------------------------------------

/**
 * What Git has to do in a repository, and how it is after that.
 * @typedef {{ args: string[], settings?: Record<string, string>, more?: Record<string, string>, to: { branch: string, head: string }, text: string, brought?: Brought }} Step
 */

/**
 * Lets Git move a repository while it's still what the person saw. When another Git is busy in it, that's over soon, but
 * it can leave something else behind. So this waits for it, and each try looks at everything again.
 * @param {object} repo As the project has it.
 * @param {object} seen What the person saw, see `standingOf`.
 * @param {(now: object) => Promise<Result | Step>} plan What to do with it as it is now, or why not.
 * @param {() => Promise<string | null>} objection What came up since the person said yes.
 * @returns {Promise<Result>}
 */
async function move(repo, seen, plan, objection) {
  const lock = join((await gitFolders(repo.checkout)).own, 'index.lock')
  for (let tries = 1; ; tries++) {
    // At the end, Git itself says that there's another one.
    const isFree = () => tries === MOST_TRIES || !existsSync(lock)
    if (!isFree()) {
      await soon(tries)
      continue
    }
    // Orca can need a moment for its answer, and the last look has to be right before Git starts.
    const objected = await objection()
    const now = await standingNow(repo)
    if (!now) return unreadable
    if (now.mark !== seen.mark) return CHANGED
    const step = await plan(now)
    if ('state' in step) return step
    const problem = objected ?? (await whyNotHere(now))
    if (problem) return say('stays', problem)
    const answer = isFree() && await act(step.args, {
      cwd: now.folder,
      // A repository inside of this one can have files that somebody needs, and Git would replace them without a word.
      settings: { 'submodule.recurse': 'false', ...step.settings },
      more: step.more
    })
    if (answer && (tries === MOST_TRIES || !/index\.lock': File exists/.test(answer.stderr))) return outcome(repo, now, answer, step)
    await soon(tries)
  }
}

/**
 * What Git itself says about where it would do something. The plugin doesn't read all of its settings, and this is the
 * last thing before Git starts.
 */
async function whyNotHere({ folder, branch, head }) {
  const { stdout } = await run('git', ['rev-parse', '--is-inside-work-tree', '--show-prefix', 'HEAD', '--symbolic-full-name', 'HEAD'], { cwd: folder })
  const [isInside, prefix, id, name] = stdout.split('\n')
  if (isInside !== 'true' || prefix) return "Git's settings say that its files are in another folder. Do it in a terminal."
  return id === head && name === (branch ? `refs/heads/${branch}` : 'HEAD') ? null : CHANGED.text
}

const nothing = async () => null

/**
 * Gets what's new for the branch that's checked out, and moves it there when it has nothing of its own.
 * @param {object} repo As the project has it.
 * @param {object} seen What the person saw, see `standingOf`.
 * @param {{ isOne?: boolean, objection?: () => Promise<string | null> }} [how] See `pullOf` and `move`.
 * @returns {Promise<Result>}
 */
export async function pullOne(repo, seen, { isOne = false, objection = nothing } = {}) {
  /** Whether it can be pulled at all, whatever is on the remote. */
  const canPull = (standing) => pullOf({ ...standing, ahead: 0, behind: 1, changed: 0 })
  let verdict = canPull(seen)
  if (verdict.state === 'alone' && seen.remote) {
    // Somebody else can have pushed a branch with this name. Or it belongs to one that nobody here had seen yet.
    const answer = await fetchOne(seen)
    if (answer.state !== 'done') return answer
    const now = await standingNow(repo)
    if (!now) return unreadable
    if (now.mark !== seen.mark) return CHANGED
    verdict = canPull(now)
  }
  if (verdict.state !== 'ready') return verdict
  const { branch, folder, follows } = seen
  const settings = await settingsIn(folder)
  const [remote, merges] = [settings(`branch.${branch}.remote`).at(-1), settings(`branch.${branch}.merge`)]
  if (![follows.remote, ...settings(`remote.${follows.remote}.url`)].includes(remote) || merges.some((ref) => ref !== `refs/heads/${follows.name}`)) return say('stays', `Git's settings say something else about what ${branch} follows. Pull it in a terminal.`)
  const problem = await fetchFrom(folder, follows.remote, settings, follows.name)
  if (problem) return problem
  // What's written down here about the remote can be old, and nothing moves because of that. This is from right now, and
  // it has to be in both places: another fetch can have written down something else in the first one meanwhile.
  const fetched = (await fetchedIn(folder)).get(follows.name)
  return move(repo, seen, async (now) => {
    const target = fetched && (await now.look.tipOf(`refs/remotes/${follows.remote}/${follows.name}`)) === fetched ? fetched : null
    const way = target && (await apart(now.folder, now.head, target))
    const last = pullOf({ ...now, ahead: way?.onlyA ?? null, behind: way?.onlyB ?? null }, { isOne })
    return last.state !== 'ready' ? last : {
      args: ['merge', '-q', '--ff-only', '--no-squash', '--no-autostash', '--no-overwrite-ignore', target],
      // These could make something else out of it, like a merge commit.
      settings: { [`branch.${branch}.mergeOptions`]: '' },
      more: { GIT_REFLOG_ACTION: 'pull' },
      to: { branch, head: target },
      text: plural(way.onlyB, 'new commit'),
      brought: { folder: now.folder, identity: now.look.identity, branch, from: now.head, to: target, commits: way.onlyB }
    }
  }, objection)
}

/**
 * Checks out another branch. When only a remote has it, this makes one here that follows it.
 * @param {object} repo As the project has it.
 * @param {object} seen What the person saw, see `standingOf`.
 * @param {{ to: string, remote?: string | null, isSure?: boolean, objection?: () => Promise<string | null> }} how With
 *   `remote`, it's that one's branch, and with null, the one that's here. Without it, either is fine. For the others,
 *   see `switchOf` and `move`.
 * @returns {Promise<Result>}
 */
export const switchOne = (repo, seen, { to, remote, isSure = false, objection = nothing }) => move(repo, seen, async (now) => {
  const verdict = switchOf(now, to, { isSure })
  if (verdict.state !== 'ready') return verdict
  // Git would take it for one of its options.
  if (to.startsWith('-')) return say('stays', `${to} isn't a name that Git can check out safely.`)
  const isHere = now.names.includes(to)
  // The one here and the one on the remote can be about something else. They chose one of them, and since then, somebody
  // made or deleted the one here.
  if (remote !== undefined && isHere === Boolean(remote)) return CHANGED
  const ref = isHere ? `refs/heads/${to}` : `refs/remotes/${remote ?? now.remote}/${to}`
  const head = await now.look.tipOf(ref)
  if (!head) return say('stays', `There's no ${to} in it.`)
  return {
    args: ['switch', '-q', '--no-guess', '--no-overwrite-ignore', ...(isHere ? [to] : ['--track', '-c', to, ref])],
    to: { branch: to, head },
    text: now.branch ? `${now.branch} → ${to}` : `On ${to} now`
  }
}, objection)

/** Looks at what's there after Git is done, because Git can say yes and leave something behind, or no and be there. */
async function outcome(repo, before, answer, { to, text, brought }) {
  if (answer.error?.code === 'STILL_RUNNING') return say('unsure', whyNot(answer))
  const after = await standingNow(repo)
  const why = answer.error && whyNot(answer)
  if (!after) return say('unsure', [why, UNREADABLE].filter(Boolean).join(' '))
  const isAt = (place) => after.branch === place.branch && after.head === place.head && !after.busy
  const hasSameFiles = after.files.join('\n') === before.files.join('\n')
  const moved = (state, text, branch = to.branch) => ({ ...say(state, text), ...(brought && { brought: { ...brought, branch } }) })
  if (isAt(to)) {
    if (!hasSameFiles) return moved('unsure', `${text}, but some files aren't as Git has them. Another program can have had them open. Look at it in Source Control.`)
    // Git leaves a repository inside of this one where it is, also when this one wants another commit of it now.
    const left = after.inners.filter((path) => !before.inners.includes(path))
    const trouble = why ?? (left.length ? `${left.join(', ')} ${left.length > 1 ? 'are repositories' : 'is a repository'} inside of it, and still at another commit. Before you run git submodule update, save the files in there that Git ignores, because it can replace them.` : null)
    return { ...moved('done', text), ...(trouble && { trouble }) }
  }
  if (isAt(before) && hasSameFiles) return say('failed', why ?? 'Git said that it worked, but nothing moved.')
  if (to.branch === before.branch && after.branch !== to.branch) {
    const { branch } = after
    const mine = await after.look.tipOf(`refs/heads/${to.branch}`)
    if (mine === to.head && !why) return { ...moved('done', text), trouble: `Somebody went to ${branch ?? 'a commit'} at the same moment, and that's what's checked out now.` }
    // Git moves the branch that's checked out by then, as long as it was at the same commit.
    const was = before.look.branches.find(({ name }) => name === branch)?.head
    if (!why && mine === before.head && was === mine && isAt({ branch, head: to.head })) return moved('unsure', `Somebody went to ${branch} at the same moment, so that moved, and ${to.branch} didn't. To see where it was before, run git reflog in it.`, branch)
  }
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
 * @param {{ repo: string, label?: string, folder?: string | null, branch?: string | null, gitFolder: string, work: () => Promise<Result> }[]} items
 *   `label` is what to call it when the name isn't enough. `folder` and `branch` are what it's about.
 * @param {(job: Job) => void} tell Hears about every step.
 * @param {() => Promise<unknown>} [last] What belongs to it once Git is done with all of them.
 * @typedef {{ kind: string, at: number, total: number, doing: string[], results: (Result & { repo: string, label: string, folder: string | null, branch: string | null })[], isRunning: boolean, isStopping: boolean, isEnding: boolean, endedAt: number | null, stop: () => void, ended: Promise<void>, identity?: string | null, summary?: import('./protocol').Summary }} Job
 * The panel's worker adds `identity`, which folder the workspace was, and `summary`, how it goes with the agent that sums it up.
 * @returns {Job} With `stop`, the ones that nobody started yet stay as they are. The others get to their end: Git doesn't
 *   clean up when somebody ends it on Windows.
 */
export function startJob(kind, items, tell, last = async () => {}) {
  const job = { kind, at: Date.now(), total: items.length, doing: [], results: [], isRunning: true, isStopping: false, isEnding: false, endedAt: null, stop: () => void (job.isStopping = true) }
  const one = ({ repo, label = repo, folder = null, branch = null, gitFolder, work }) => inTurn(() => inLine(gitFolder, async () => {
    const about = { repo, label, folder, branch }
    if (job.isStopping) return job.results.push({ ...about, state: 'stopped', text: '' })
    job.doing.push(label)
    tell(job)
    const result = await work().catch(({ message }) => say('unsure', message))
    job.doing = job.doing.filter((name) => name !== label)
    job.results.push({ ...about, ...result })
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
