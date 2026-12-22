// Puts pieces of work from different repositories together into changes. A change is one thing that
// somebody wanted done, however many repositories it took. This asks nobody: it only reads what the
// other files found out.
import { join } from 'node:path'
import { approvedRound } from './collab.mjs'
import { isSame, wayTo } from './paths.mjs'

/**
 * Groups the work. The strongest reason wins, and every part remembers its own:
 * - `described`: an agent said that it belongs to this change.
 * - `task`: it's in the same Orca task folder.
 * - `run`: Adversarial Collab reviewed it as part of the same task.
 * - `name`: only the branch has the same name. That's a guess, and it's shown as one.
 *
 * @param {{ pieces: object[], descriptions?: object[], runs?: object[], project: { folder: string, here: string } }} found
 */
export function groupWork({ pieces, descriptions = [], runs = [], project }) {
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
    const mine = commits.map((commit) => pieces.find((piece) => isPiece(piece, commit, run, project))).filter(Boolean)
    const inTask = groups.find((group) => group.task && group.parts.some(({ place }) => place?.id === group.task && isSame(place.root, run.folder)))
    let group = inTask ?? mostOf(groups, mine)
    if (!group && mine.some((piece) => !taken.has(piece))) groups.push((group = newGroup(`run:${run.id}`)))
    if (!group) {
      if (['starting', 'running'].includes(run.status)) loose.push(run)
      continue
    }
    for (const piece of mine) if (!taken.has(piece)) add(group, piece, 'run')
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

  const rest = pieces.filter((piece) => !taken.has(piece) && !piece.isEmpty)
  return { changes: groups.map((group) => finish(group, project)).filter(Boolean), notOnABranch: rest, looseRuns: loose }
}

const newGroup = (id, more = {}) => ({ id, task: null, description: null, run: null, ...more, parts: [] })

/** Whether a commit of a run is about this piece of work. The run names folders from where it was started. */
function isPiece(piece, { repo, branch }, run, project) {
  if (piece.branch !== branch) return false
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
    const count = group.parts.filter((part) => pieces.some((piece) => piece.id === part.id)).length
    if (count > most) [best, most] = [group, count]
  }
  return best
}

// ---- What a change is about --------------------------------------------------------------------

const isMerged = ({ pull, isEmpty, uncommitted, notInPull }) => pull?.state === 'merged' && !uncommitted && (isEmpty || !notInPull)
const isClosed = ({ pull, uncommitted, notInPull }) => pull?.state === 'closed' && !uncommitted && !notInPull

function finish(group, project) {
  const { description, run } = group
  const about = new Map((description?.repositories ?? []).map((item) => [item.name, item]))
  const round = run && approvedRound(run)
  const isPart = (part) => !part.isEmpty || part.pull || part.how === 'described' || part.busy
  const parts = group.parts.filter(isPart).map((part) => {
    const { what = null, after = [] } = (part.how === 'described' && about.get(part.repo)) || {}
    return { ...part, what, after, isMerged: isMerged(part), isClosed: isClosed(part), approval: round ? approvalOf(part, round, run, project) : null }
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
    isGuess: parts.length > 1 && parts.some(({ how }) => how === 'name'),
    untouched: group.parts.filter((part) => !isPart(part)).map(({ repo }) => repo),
    run,
    isApproved: Boolean(round),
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
  const stepOf = ({ repo, after }, above) => {
    if (steps.has(repo)) return steps.get(repo)
    // A circle has no first one. `describe` refuses it, but the file can say anything.
    if (above.includes(repo)) return 1
    const before = after.filter((name) => names.has(name) && name !== repo).map((name) => stepOf(parts.find((part) => part.repo === name), [...above, repo]))
    const step = 1 + Math.max(0, ...before)
    steps.set(repo, step)
    return step
  }
  for (const part of parts) stepOf(part, [])
  return steps
}

/**
 * What an approval is still worth. It was for one exact commit in each repository, so anything after
 * that isn't covered.
 */
function approvalOf(part, round, run, project) {
  const commit = round.commits.find((item) => isPiece(part, item, run, project))
  if (!commit) return { state: 'outside', commit: null }
  // Files that were there before the task aren't part of it, and the reviewers were told so.
  const isClean = part.uncommitted === part.fromBefore.length
  // What GitHub would merge counts as much as what's here.
  const isCurrent = part.head === commit.id && isClean && (!part.pull || part.pull.head === commit.id)
  return { state: isCurrent ? 'current' : 'changed', commit: commit.id }
}

// ---- What's next -------------------------------------------------------------------------------

/** What keeps a pull request from being merged, as far as anybody can see from here. */
export function obstacles(part) {
  const { pull } = part
  const found = []
  // Files that were there before the task are somebody else's.
  if (part.uncommitted > part.fromBefore.length) found.push('uncommitted')
  if (!pull) return [...found, { local: 'no-remote', elsewhere: 'not-on-github', known: 'no-pull' }[part.github] ?? 'no-answer']
  if (pull.state === 'closed') return [...found, 'closed']
  // What came after the merge needs a new one.
  if (pull.state === 'merged') return part.notInPull ? [...found, 'no-pull'] : found
  if (part.notInPull) found.push('not-pushed')
  if (part.onlyInPull || part.notInPull === null) found.push('not-here')
  if (pull.hasConflicts) found.push('conflicts')
  if (pull.checks.state === 'failed') found.push('checks-failed')
  if (pull.checks.state === 'running') found.push('checks-running')
  if (pull.checks.state === 'unknown') found.push('unknown')
  if (pull.review === 'changes') found.push('changes-requested')
  if (pull.review === 'required') found.push('needs-review')
  if (pull.state === 'draft') found.push('draft')
  if (!found.length && pull.canMerge === 'behind') found.push('behind')
  if (!found.length && pull.canMerge === 'no') found.push('blocked')
  if (!found.length && pull.canMerge === 'unknown') found.push('unknown')
  return found
}

/** The repositories that have to be merged before this one and aren't yet. */
export const waitsFor = (part, parts) => part.after.filter((name) => parts.some((other) => other.repo === name && !other.isMerged))

/** What was merged although something it needs wasn't. */
export const mergedTooSoon = ({ parts }) => parts.filter((part) => part.isMerged && waitsFor(part, parts).length)

/** The ones whose turn it is. Whether they can be merged is another question, see `obstacles`. */
export function nextInOrder({ parts, hasOrder }) {
  const open = parts.filter((part) => !part.isMerged && !part.isClosed)
  return hasOrder ? open.filter((part) => !waitsFor(part, parts).length) : open
}
