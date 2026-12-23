// Puts pieces of work from different repositories together into changes. A change is one thing that
// somebody wanted done, however many repositories it took. This asks nobody: it only reads what the
// other files found out.
import { basename, join } from 'node:path'
import { approvedRound, changedSince, earlierIn, isRunning } from './collab.mjs'
import { byPath, isInside, isSame, keyOf, namesOf, wayTo } from './paths.mjs'
import { hasCommit, lostPiece, separate } from './work.mjs'

/**
 * Groups the work. The strongest reason wins, and every part remembers its own:
 * - `described`: an agent said that it belongs to this change.
 * - `task`: it's in the same Orca task folder.
 * - `run`: Adversarial Collab reviewed it as part of the same task.
 * - `since`: it changed in the folder of a task that's still running. That's a guess.
 * - `name`: only the branch has the same name. That's a guess too, and both are shown as one.
 *
 * What somebody named or approved stays in the change, also when it's nowhere to be found. After a while, nobody
 * looks for it anymore, and a change with nothing else in it is over.
 *
 * @param {{ pieces: object[], descriptions?: object[], runs?: object[], project: { folder: string, here: string }, now?: number, gitHubAbout?: (repo: string, branch: string) => string }} found
 *   `gitHubAbout` says what's known on GitHub about a branch that isn't here, as in a piece of work.
 */
export function groupWork({ pieces, descriptions = [], runs = [], project, now = Date.now(), gitHubAbout = () => 'known' }) {
  const groups = []
  const taken = new Set()
  const add = (group, piece, how) => {
    taken.add(piece)
    group.parts.push({ ...piece, how })
  }
  const lose = (group, name, branch, how) => group.parts.push({ ...lostPiece(name, branch), github: gitHubAbout(name, branch), how })
  const inRepo = Map.groupBy(pieces.filter(({ isAside }) => !isAside), ({ repo }) => repo)
  const names = new Map(pieces.map(({ folder, repo }) => [keyOf(folder), repo]))
  const nameOf = (run, commit) => repoOf(run, commit, names, project)

  /** The piece of work that a commit of a run is about, or null when it's nowhere. */
  const reviewedPieces = new Map()
  const pieceOf = (run, commit) => {
    if (!reviewedPieces.has(commit)) reviewedPieces.set(commit, findPiece(run, commit))
    return reviewedPieces.get(commit)
  }
  function findPiece(run, commit) {
    const all = inRepo.get(nameOf(run, commit)) ?? []
    const folder = join(run.folder, commit.repo)
    const named = all.filter((piece) => {
      if (piece.branch !== commit.branch) return false
      // On a branch that they share, each task has a piece of its own.
      if (piece.task || (run.staysOnBranch && piece.isLoose)) return piece.task === run.id
      // Somewhere else, it can be something new with the same name.
      return !piece.place || isSame(piece.folder, folder)
    })
    // Somebody can have moved the commit to another branch.
    return named.find((piece) => !isLost(piece)) ?? all.find((piece) => !piece.isLoose && hasCommit(piece, commit.id)) ?? named[0] ?? null
  }

  // A newer description of the same work replaces an older one.
  for (const description of [...descriptions].sort((a, b) => b.updatedAt - a.updatedAt)) {
    const group = newGroup(`described:${description.id}`, { description, task: description.task })
    for (const { name, branch } of description.repositories) {
      const all = inRepo.get(name) ?? []
      // In a task folder the agent can still rename the branch. Once the folder is gone, only the name is left.
      const findIn = (some) => description.task
        ? (some.find(({ place }) => place?.id === description.task) ?? some.find((item) => item.branch === branch && item.place?.kind !== 'task'))
        : some.find((item) => item.branch === branch)
      const piece = findIn(all.filter((item) => !taken.has(item)))
      if (piece) add(group, piece, 'described')
      else if (!findIn(all)) lose(group, name, branch, 'described')
    }
    if (group.parts.some(({ folder }) => folder)) groups.push(group)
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
    const reviewed = new Set((run.rounds.at(-1)?.commits ?? []).map((commit) => pieceOf(run, commit)))
    const mine = pieces.filter((piece) => (piece.task === run.id && !isAllEarlier(piece, run)) || reviewed.has(piece))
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
    if (piece.isAside) {
      const group = newGroup(`pull:${piece.pull.repo}#${piece.pull.number}`)
      add(group, piece, 'name')
      groups.push(group)
      continue
    }
    const isThere = ({ parts }, isIts) => parts.some((part) => isIts(part) && !isLost(part))
    // Two of Orca's tasks can use the same name for different things, so a name never adds to one. And no change has
    // the same repository twice.
    const known = groups.filter((group) => !group.task && isThere(group, ({ branch }) => branch === piece.branch) && !isThere(group, ({ repo }) => repo === piece.repo))
    let group = known.length === 1 ? known[0] : byName.get(piece.branch)
    if (!group) {
      group = newGroup(`branch:${piece.branch}`)
      byName.set(piece.branch, group)
      groups.push(group)
    }
    group.parts = group.parts.filter(({ repo }) => repo !== piece.repo)
    add(group, piece, 'name')
  }

  for (const group of groups) {
    const { run } = group
    for (const commit of (run && approvedRound(run)?.commits) ?? []) {
      const name = nameOf(run, commit)
      if (!pieceOf(run, commit) && !group.parts.some(({ repo }) => repo === name)) lose(group, name, commit.branch, 'run')
    }
    group.parts = group.parts.map((part) => ownWork(part, run))
  }
  const rest = pieces.filter((piece) => !taken.has(piece) && !piece.isEmpty).map((piece) => ownWork(piece))
  const earlier = groups.flatMap(({ parts }) => parts).filter(({ fromBefore }) => fromBefore.length).map(earlierWork)
  /** The commit of a round that a part stands for. When that's nowhere, it's still about the same repository. */
  const commitOf = (part, { commits }, run) => commits.find((commit) => pieceOf(run, commit)?.id === part.id) ?? commits.find((commit) => !pieceOf(run, commit) && nameOf(run, commit) === part.repo)
  const changes = []
  for (const group of groups) {
    const change = finish(group, project, commitOf)
    if (change) changes.push(change)
    // There's nothing to see of it yet, but somebody is on it.
    else if (group.run && isRunning(group.run, now)) loose.push(group.run)
  }
  return { changes, notOnABranch: [...rest, ...earlier].sort(byRepo), looseRuns: loose.sort((a, b) => b.createdAt - a.createdAt) }
}

/**
 * The name of the repository that a commit of a run is in. A run knows folders, from where it was started, and that
 * one can be gone.
 * @param {Map<string, string>} names The name of the repository in each folder, see `keyOf`.
 */
export function repoOf(run, { repo }, names, project) {
  const folder = join(run.folder, repo)
  return names.get(keyOf(folder)) ?? ((isInside(folder, project.folder) ? wayTo(folder, project.folder) : repo) || basename(folder))
}

const byRepo = (a, b) => (a.repo === b.repo ? 0 : a.repo < b.repo ? -1 : 1)

const newGroup = (id, more = {}) => ({ id, task: null, description: null, run: null, ...more, parts: [] })

/** Whether there's anything to see or to finish. */
const hasWork = ({ isEmpty, pull, busy }) => !isEmpty || Boolean(pull ?? busy)
/** Somebody named it, but it has no branch and no pull request, and nothing says that it was merged. */
const isLost = (part) => part.isAway && !hasWork(part) && !['asking', 'unknown'].includes(part.github)
/** Whether all of it was there before the task. */
const isAllEarlier = (piece, run) => !piece.commits.length && piece.uncommitted > 0 && piece.uncommitted === earlierIn(piece, run).length

/** A piece of work without the files that were there before the task. They're somebody else's. */
function ownWork(piece, run) {
  const earlier = earlierIn(piece, run)
  if (!earlier.length) return { ...piece, fromBefore: [] }
  const names = new Set(earlier.flatMap(namesOf))
  const isTheirs = (file) => file.isLoose && namesOf(file).some((name) => names.has(name))
  const kept = piece.files.filter((file) => !isTheirs(file))
  // What a commit does with the same file is still part of the work.
  const isThere = new Set(kept.flatMap(namesOf))
  const files = [...kept, ...piece.inCommits.filter(({ path }) => !isThere.has(path))].sort(byPath)
  return {
    ...piece,
    files,
    fromBefore: (piece.sinceHead ?? piece.files).filter(isTheirs),
    uncommitted: piece.uncommitted - earlier.length,
    conflicts: piece.conflicts - earlier.filter(({ isConflict }) => isConflict).length,
    isEmpty: !files.length && !piece.commits.length
  }
}

/** And those files, which are still as loose as they were. */
const earlierWork = (part) => ({ ...separate(part, 'files from before'), how: null, task: null, pull: null, base: part.head, commits: [], otherCommits: [], inCommits: [], files: part.fromBefore, uncommitted: part.fromBefore.length, fromBefore: [], isFromBefore: true, isEmpty: false })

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
/** Whether there's something left to do for a part, as far as anybody knows. */
export const isOpen = (part) => !part.isMerged && !part.isClosed && !part.isLost

function finish(group, project, commitOf) {
  const { description, run } = group
  const about = new Map((description?.repositories ?? []).map((item) => [item.name, item]))
  const round = run && approvedRound(run)
  const last = run?.rounds.at(-1)
  const all = group.parts.map((part) => {
    const { what = null, after = [] } = (part.how === 'described' && about.get(part.repo)) || {}
    return { ...part, what, after, isMerged: isMerged(part) || isLanded(part), isClosed: isClosed(part), isLost: isLost(part), approval: round ? standingOf(part, commitOf(part, round, run)) : null }
  })
  // Somebody has to say so before a repository that was named or approved is out.
  const isNamed = ({ how, approval, repo }) => how === 'described' || (approval?.commit && !description?.without.includes(repo))
  let parts = all.filter((part) => hasWork(part) || isNamed(part))
  // Nothing of it is left at all.
  if (parts.every((part) => part.isLost)) parts = []
  // A repository from somewhere else belongs to the original folder too, although it isn't in it.
  const isOriginal = !project.isTask && isSame(project.here, project.folder)
  const isHere = group.parts.some(({ folder, place }) => place && (isInside(folder, project.here) || (isOriginal && place.kind === 'original')))
  const place = placeOf(group.parts)
  // Where nobody did anything yet, there's nothing to show. But Orca shows the workspace that's open already.
  if (!parts.length && !(place?.root && isSame(place.root, project.here))) return null
  const hasOrder = parts.some(({ after }) => after.length)
  // Without an order, any of the others can need it.
  const isNeeded = ({ repo }) => parts.some(isOpen) && (!hasOrder || parts.some(({ after }) => after.includes(repo)))
  parts = parts.map((part) => ({ ...part, isMissed: part.isLost && (Boolean(part.approval?.commit) || isNeeded(part)) }))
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
    hasOrder,
    isGuess: parts.length > 1 && parts.some(({ how }) => how === 'name' || how === 'since'),
    untouched: group.parts.filter((part) => !part.isAway && !parts.some(({ id }) => id === part.id)).map(({ repo }) => repo),
    run,
    isApproved: Boolean(round),
    /** The reviewers had the last word and it was no, until somebody changes something or takes it as it is. */
    isUndecided: run?.status === 'needs-human' && !parts.some((part) => part.isMerged || part.pull?.state === 'open' || (last && standingOf(part, commitOf(part, last, run)).state === 'changed')),
    isFinished: parts.length > 0 && !parts.some((part) => isOpen(part) || part.isMissed),
    isHere,
    place,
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
function standingOf(part, commit) {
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
  // What's on main without a pull request only has to get there on the remote too.
  if (!pull && (part.task || part.isOver) && part.github !== 'local') return part.commits.length && part.notPushed !== 0 ? [...found, 'only-here'] : found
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
export const missingFor = (part, parts) => parts.filter(({ repo, isMerged, isLost, github, pull }) => part.after.includes(repo) && !isMerged && !isLost && pull?.state !== 'merged' && (github === 'local' || (github === 'known' && !pull?.isOld)))

/** What was merged although something it needs wasn't. */
export const mergedTooSoon = ({ parts }) => parts.filter((part) => part.isMerged && missingFor(part, parts).length)

/** What was closed without a merge although something else still waits for it. */
export const closedTooSoon = ({ parts }) => parts.filter((part) => part.isClosed && parts.some((other) => isOpen(other) && other.after.includes(part.repo)))

/** The ones whose turn it is. Whether they can be merged is another question, see `obstacles`. */
export function nextInOrder({ parts, hasOrder }) {
  const open = parts.filter(isOpen)
  return hasOrder ? open.filter((part) => !waitsFor(part, parts).length) : open
}
