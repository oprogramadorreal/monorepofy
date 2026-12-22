// Puts pieces of work from different repositories together into changes. A change is one thing that
// somebody wanted done, however many repositories it took. This asks nobody: it only reads what the
// other files found out.
import { join } from 'node:path'
import { approvedRound, changedSince, earlierIn, isRunning } from './collab.mjs'
import { isSame, wayTo } from './paths.mjs'

/**
 * Groups the work. The strongest reason wins, and every part remembers its own:
 * - `described`: an agent said that it belongs to this change.
 * - `task`: it's in the same Orca task folder.
 * - `run`: Adversarial Collab reviewed it as part of the same task.
 * - `since`: it changed in the folder of a task that's still running. That's a guess.
 * - `name`: only the branch has the same name. That's a guess too, and both are shown as one.
 *
 * @param {{ pieces: object[], descriptions?: object[], runs?: object[], project: { folder: string, here: string }, now?: number }} found
 */
export function groupWork({ pieces, descriptions = [], runs = [], project, now = Date.now() }) {
  const groups = []
  const taken = new Set()
  const add = (group, piece, how) => {
    taken.add(piece)
    group.parts.push({ ...piece, how })
  }

  // A newer description of the same work replaces an older one.
  for (const description of [...descriptions].sort((a, b) => b.updatedAt - a.updatedAt)) {
    const group = newGroup(`described:${description.id}`, { description, task: description.task })
    for (const { name, branch } of description.repositories) {
      const free = pieces.filter((piece) => piece.repo === name && !taken.has(piece))
      // In a task folder the agent can still rename the branch. Once the folder is gone, only the name is left.
      const piece = description.task
        ? (free.find(({ place }) => place?.id === description.task) ?? free.find((item) => item.branch === branch && item.place?.kind !== 'task'))
        : free.find((item) => item.branch === branch)
      if (piece) add(group, piece, 'described')
    }
    if (group.parts.length) groups.push(group)
  }

  for (const piece of pieces) {
    if (taken.has(piece) || piece.place?.kind !== 'task') continue
    let group = groups.find(({ task }) => task === piece.place.id)
    if (!group) groups.push((group = newGroup(piece.place.id, { task: piece.place.id })))
    add(group, piece, 'task')
  }

  const loose = []
  for (const run of runs) {
    // The newest round says what the task is about now. Older ones can have had other repositories.
    const commits = run.rounds.at(-1)?.commits ?? []
    const mine = pieces.filter((piece) => (piece.task === run.id && !isAllEarlier(piece, run)) || commits.some((commit) => isPiece(piece, commit, run, project)))
    const isOn = isRunning(run, now)
    // Until the next round, this is all that anybody can tell.
    const since = isOn ? changedSince(run, pieces).filter((piece) => !mine.includes(piece) && hasWork(piece)) : []
    const inTask = groups.find((group) => group.task && group.parts.some(({ place }) => place?.id === group.task && isSame(place.root, run.folder)))
    let group = inTask ?? mostOf(groups, mine) ?? (isOn ? describedBy(run, groups, since) : null)
    if (!group && [...mine, ...since].some((piece) => !taken.has(piece) && hasWork(piece))) groups.push((group = newGroup(`run:${run.id}`)))
    if (!group) {
      if (isOn) loose.push(run)
      continue
    }
    for (const piece of mine) if (!taken.has(piece)) add(group, piece, 'run')
    for (const piece of since) if (!taken.has(piece)) add(group, piece, 'since')
    // The newest one is what counts. The others are history.
    group.run ??= run
  }

  const byName = new Map()
  for (const piece of pieces) {
    if (taken.has(piece) || piece.isLoose) continue
    // Two of Orca's tasks can use the same name for different things, so a name never adds to one.
    const known = groups.filter((group) => !group.task && group.parts.some(({ branch }) => branch === piece.branch))
    let group = known.length === 1 ? known[0] : byName.get(piece.branch)
    if (!group) {
      group = newGroup(`branch:${piece.branch}`)
      byName.set(piece.branch, group)
      groups.push(group)
    }
    add(group, piece, 'name')
  }

  for (const group of groups) group.parts = group.parts.map((part) => ownWork(part, group.run))
  const rest = pieces.filter((piece) => !taken.has(piece) && !piece.isEmpty).map((piece) => ownWork(piece))
  const earlier = groups.flatMap(({ parts }) => parts).filter(({ fromBefore }) => fromBefore.length).map(earlierWork)
  return { changes: groups.map((group) => finish(group, project)).filter(Boolean), notOnABranch: [...rest, ...earlier].sort(byRepo), looseRuns: loose }
}

const byRepo = (a, b) => (a.repo === b.repo ? 0 : a.repo < b.repo ? -1 : 1)

const newGroup = (id, more = {}) => ({ id, task: null, description: null, run: null, ...more, parts: [] })

/** Whether there's anything to see or to finish. */
const hasWork = ({ isEmpty, pull, busy }) => !isEmpty || Boolean(pull ?? busy)
/** Somebody described it, but it has no branch and no pull request anymore, as far as anybody can tell from here. */
const isGone = (part) => part.isAway && !hasWork(part) && !['asking', 'unknown'].includes(part.github)
/** Whether all of it was there before the task. */
const isAllEarlier = (piece, run) => !piece.commits.length && piece.uncommitted > 0 && piece.uncommitted === earlierIn(piece, run).length

/** A piece of work without the files that were there before the task. They're somebody else's. */
function ownWork(piece, run) {
  const paths = earlierIn(piece, run)
  if (!paths.length) return { ...piece, fromBefore: [] }
  const fromBefore = piece.files.filter(({ path, isCommitted }) => paths.includes(path) && !isCommitted)
  const files = piece.files.filter((file) => !fromBefore.includes(file))
  return { ...piece, files, fromBefore, uncommitted: piece.uncommitted - fromBefore.length, isEmpty: !files.length && !piece.commits.length }
}

/** And those files, which are still as loose as they were. */
const earlierWork = (part) => ({ ...part, id: `${part.id}\nfiles from before`, how: null, task: null, pull: null, base: part.head, commits: [], otherCommits: [], files: part.fromBefore, uncommitted: part.fromBefore.length, fromBefore: [], isFromBefore: true, isEmpty: false })

/**
 * What the lead of a running task said about it. Orca tells which chat wrote a description, but not for
 * every agent. Then it takes most of what the task changed so far.
 */
function describedBy(run, groups, since) {
  const described = groups.filter(({ description }) => description)
  const own = described.filter(({ description: { chats, updatedAt } }) => chats.includes(run.chat) && updatedAt >= run.createdAt)
  if (own.length) return mostOf(own, since) ?? own[0]
  const best = mostOf(described.filter(({ description }) => !description.chats.length), since)
  return best && countOf(best, since) * 2 > since.length ? best : null
}

/** Whether a commit of a run is about this piece of work. The run names folders from where it was started. */
function isPiece(piece, { repo, branch }, run, project) {
  if (piece.branch !== branch) return false
  // On a branch that they share, each task has a piece of its own.
  if (piece.task || (run.staysOnBranch && piece.isLoose)) return piece.task === run.id && isSame(piece.folder, join(run.folder, repo))
  const folder = join(run.folder, repo)
  if (isSame(piece.folder, folder)) return true
  // Its task folder can be gone, or the branch isn't checked out there anymore. The repository is still
  // the one with that name, but only for a run in this project.
  return !piece.place && piece.repo === (isSame(run.folder, project.folder) ? repo : wayTo(folder, project.folder))
}

/** The group with most of these pieces. */
function mostOf(groups, pieces) {
  let best = null
  let most = 0
  for (const group of groups) {
    const count = countOf(group, pieces)
    if (count > most) [best, most] = [group, count]
  }
  return best
}

const countOf = (group, pieces) => group.parts.filter((part) => pieces.some((piece) => piece.id === part.id)).length

// ---- What a change is about --------------------------------------------------------------------

const isMerged = ({ pull, isEmpty, uncommitted, notInPull }) => pull?.state === 'merged' && !uncommitted && (isEmpty || !notInPull)
/** What a task did on main is where it belongs once it's pushed, or right away without a remote. */
const isLanded = ({ hasLanded, isOver, pushed, notPushed, github }) => hasLanded || (isOver && (pushed ? notPushed === 0 : github === 'local'))
const isClosed = ({ pull, uncommitted, notInPull }) => pull?.state === 'closed' && !uncommitted && !notInPull

function finish(group, project) {
  const { description, run } = group
  const about = new Map((description?.repositories ?? []).map((item) => [item.name, item]))
  const round = run && approvedRound(run)
  const last = run?.rounds.at(-1)
  const isPart = (part) => hasWork(part) || (part.how === 'described' && !isGone(part))
  const parts = group.parts.filter(isPart).map((part) => {
    const { what = null, after = [] } = (part.how === 'described' && about.get(part.repo)) || {}
    return { ...part, what, after, isMerged: isMerged(part) || isLanded(part), isClosed: isClosed(part), approval: round ? standingOf(part, round, run, project) : null }
  })
  const isHere = group.parts.some(({ folder, place }) => (place?.kind === 'original' ? isSame(project.here, project.folder) : place && isSame(place.root ?? folder, project.here)))
  // A task that nobody has worked on yet. Orca shows its workspace already.
  if (!parts.length && !isHere) return null
  const steps = stepsOf(parts)
  parts.sort((a, b) => steps.get(a.repo) - steps.get(b.repo) || (a.repo < b.repo ? -1 : 1))
  return {
    id: group.id,
    task: group.task,
    title: description?.title ?? run?.title ?? null,
    why: description?.why ?? null,
    by: description?.by ?? null,
    parts: parts.map((part) => ({ ...part, step: steps.get(part.repo) })),
    // Only what somebody said is an order. Without that, nobody knows which one goes first.
    hasOrder: parts.some(({ after }) => after.length),
    isGuess: parts.length > 1 && parts.some(({ how }) => how === 'name' || how === 'since'),
    untouched: group.parts.filter((part) => !isPart(part)).map(({ repo }) => repo),
    run,
    isApproved: Boolean(round),
    /** The reviewers had the last word and it was no, until somebody changes something or takes it as it is. */
    isUndecided: run?.status === 'needs-human' && !parts.some((part) => part.isMerged || part.pull?.state === 'open' || (last && standingOf(part, last, run, project).state === 'changed')),
    isFinished: parts.length > 0 && parts.every((part) => part.isMerged || part.isClosed),
    isHere,
    place: placeOf(group.parts),
    changedAt: Math.max(0, ...parts.map(({ changedAt, pull }) => Math.max(changedAt ?? 0, pull?.endedAt ?? 0))) || null
  }
}

/** Where to go to work on it: the only place that all of it is in, or none when it's in several. */
function placeOf(parts) {
  const places = parts.map(({ place }) => place).filter(Boolean)
  return places.length && places.every(({ id }) => id === places[0].id) ? places[0] : null
}

/**
 * How many others have to go before each repository, counted in steps. Two with the same number can go
 * in at the same time.
 */
export function stepsOf(parts) {
  const names = new Set(parts.map(({ repo }) => repo))
  const steps = new Map()
  const stepOf = ({ repo, after }) => {
    if (steps.has(repo)) return steps.get(repo)
    const before = after.filter((name) => names.has(name)).map((name) => stepOf(parts.find((part) => part.repo === name)))
    const step = 1 + Math.max(0, ...before)
    steps.set(repo, step)
    return step
  }
  for (const part of parts) stepOf(part)
  return steps
}

/**
 * What the word of the reviewers is still worth. It was about one exact commit in each repository, so
 * anything after that isn't covered.
 */
function standingOf(part, round, run, project) {
  const commit = round.commits.find((item) => isPiece(part, item, run, project))
  if (!commit) return { state: 'outside', commit: null, isPartial: false, isInPull: true }
  // What GitHub would merge counts as much as what's here. It can also be behind, until somebody pushes.
  const isInPull = !part.pull || part.pull.head === commit.id
  const isOnItsWay = part.notInPull > 0 && !part.onlyInPull
  const isCurrent = part.head === commit.id && !part.uncommitted && (isInPull || isOnItsWay)
  // The reviewers looked at what comes after one commit. The work can have more: on a branch that was already
  // there when the task started, or when its pull request goes into another branch by now.
  const isPartial = part.commits.some(({ id }) => id === commit.base) || part.otherCommits.includes(commit.base)
  return { state: isCurrent ? 'current' : 'changed', commit: commit.id, isPartial, isInPull }
}

// ---- What's next -------------------------------------------------------------------------------

/** What keeps a pull request from being merged, as far as anybody can see from here. */
export function obstacles(part) {
  const { pull } = part
  const found = []
  if (part.uncommitted) found.push('uncommitted')
  if (part.isEmpty && !pull && !part.isAway) return ['not-started']
  // What a task did on main needs no pull request. It only has to get there on the remote too.
  if (!pull && part.task && part.github !== 'local') return part.commits.length && part.notPushed !== 0 ? [...found, 'only-here'] : found
  if (!pull) return [...found, { local: 'no-remote', elsewhere: 'not-on-github', known: 'no-pull', asking: 'asking' }[part.github] ?? 'no-answer']
  if (pull.state === 'closed') return [...found, 'closed']
  // What came after the merge needs a new one.
  if (pull.state === 'merged') return part.notInPull ? [...found, 'no-pull'] : found
  if (part.notInPull) found.push('not-pushed')
  if (part.onlyInPull || part.notInPull === null) found.push('not-here')
  else if (!part.isIntoHere) found.push('into-not-here')
  if (pull.hasConflicts) found.push('conflicts')
  if (pull.checks.state === 'failed') found.push('checks-failed')
  if (pull.checks.state === 'running') found.push('checks-running')
  if (pull.checks.state === 'unknown') found.push('checks-unknown')
  if (pull.checks.state === 'waiting') found.push('unknown')
  if (pull.review === 'changes') found.push('changes-requested')
  if (pull.review === 'required') found.push('needs-review')
  if (pull.state === 'draft') found.push('draft')
  if (!found.length && pull.canMerge === 'behind') found.push('behind')
  if (!found.length && pull.canMerge === 'no') found.push('blocked')
  if (!found.length && pull.canMerge === 'unknown') found.push('unknown')
  if (!found.length && pull.isOld) found.push('old-answer')
  return found
}

/** The repositories that have to be merged before this one and aren't yet. */
export const waitsFor = (part, parts) => part.after.filter((name) => parts.some((other) => other.repo === name && !other.isMerged))

/** What this one needs, and surely isn't in yet. Only GitHub knows what was merged there, and new work after a merge is another story. */
export const missingFor = (part, parts) => parts.filter(({ repo, isMerged, github, pull }) => part.after.includes(repo) && !isMerged && pull?.state !== 'merged' && (github === 'local' || (github === 'known' && !pull?.isOld)))

/** What was merged although something it needs wasn't. */
export const mergedTooSoon = ({ parts }) => parts.filter((part) => part.isMerged && missingFor(part, parts).length)

/** What was closed without a merge although something else still waits for it. */
export const closedTooSoon = ({ parts }) => parts.filter((part) => part.isClosed && parts.some((other) => !other.isMerged && !other.isClosed && other.after.includes(part.repo)))

/** The ones whose turn it is. Whether they can be merged is another question, see `obstacles`. */
export function nextInOrder({ parts, hasOrder }) {
  const open = parts.filter((part) => !part.isMerged && !part.isClosed)
  return hasOrder ? open.filter((part) => !waitsFor(part, parts).length) : open
}
