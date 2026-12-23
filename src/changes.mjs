// Puts pieces of work from different repositories together into changes. A change is one thing that
// somebody wanted done, however many repositories it took. This asks nobody: it only reads what the
// other files found out.
import { basename, join } from 'node:path'
import { approvedRound, changedSince, earlierIn, isRunning } from './collab.mjs'
import { byPath, isInside, isSame, namesOf, wayTo } from './paths.mjs'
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
 * Somebody can go on with other branches. What was said about the first ones still counts while they have a pull
 * request, or can have one, so a change can have the same repository twice.
 *
 * A pull request can be checked out twice too, see `twinsIn`. It's in one change all the same.
 *
 * A newer description of the same work replaces an older one. For what the older one said about the order, see
 * `ordersIn`.
 *
 * @param {{ pieces: object[], descriptions?: object[], runs?: object[], project: { folder: string, here: string }, now?: number, gitHubAbout?: (repo: string, branch: string) => string, repoAt?: (folder: string) => string | null | undefined }} found
 *   `gitHubAbout` says what's known on GitHub about a branch that isn't here, as in a piece of work. `repoAt` says
 *   which repository is in a folder, see `repoOf`.
 */
export function groupWork({ pieces, descriptions = [], runs = [], project, now = Date.now(), gitHubAbout = () => 'known', repoAt = (folder) => pieces.find((piece) => isSame(piece.folder, folder))?.repo }) {
  const groups = []
  const taken = new Set()
  const twins = twinsIn(pieces)
  const twinsOf = (piece) => twins.get(piece) ?? [piece]
  /** The others come along with the first one, whatever the reason is why that one is there. */
  const isFirst = (piece) => twinsOf(piece)[0] === piece
  const add = (group, piece, how, what = null) => {
    // The branch that nobody found in there has another name by now.
    if (how !== 'described') group.parts = group.parts.filter(({ repo, folder }) => repo !== piece.repo || folder)
    for (const twin of twinsOf(piece)) {
      taken.add(twin)
      group.parts.push({ ...twin, how, what })
    }
  }
  const lose = (group, name, branch, how, what = null) => group.parts.push({ ...lostPiece(name, branch), github: gitHubAbout(name, branch), how, what })
  const inRepo = Map.groupBy(pieces, ({ repo }) => repo)
  const nameOf = (run, commit) => repoOf(run, commit, repoAt, project)

  /** The piece of work that a commit of a run is about, or null when it's nowhere. */
  const reviewedPieces = new Map()
  const pieceOf = (run, commit) => {
    if (!reviewedPieces.has(commit)) reviewedPieces.set(commit, findPiece(run, commit))
    return reviewedPieces.get(commit)
  }
  function findPiece(run, commit) {
    const all = (inRepo.get(nameOf(run, commit)) ?? []).filter(({ isAside }) => !isAside)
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

  /** What each description says, and what it said before about other branches, the newest first. */
  const words = descriptions.flatMap((description) => {
    const group = newGroup(`described:${description.id}`, { description, task: description.task })
    return [description, ...(description.earlier ?? [])].map(({ updatedAt, repositories }, index) => ({ group, updatedAt, repositories, isEarlier: index > 0 }))
  }).sort((a, b) => b.updatedAt - a.updatedAt)
  /** What somebody meant with the name of a branch: whether any work is `isIts`, and whether something `hasName` itself. */
  const meantBy = ({ group: { description }, updatedAt }, { name, branch }) => {
    // A new workspace can have the name of something that's long over.
    const isNewer = (item) => twinsOf(item).some((twin) => twin.branch === branch && twin.place?.kind === 'task' && twin.place.id !== description.task && twin.startedAt > updatedAt)
    const isNamed = (item) => !item.isAside && item.branch === branch && !isNewer(item)
    const hasName = (inRepo.get(name) ?? []).some(isNamed)
    // The branch can have another name in a workspace that somebody made for its pull request.
    const isIts = (item) => isNamed(item) || (!isNewer(item) && (hasName ? isFrom(item, branch) : wasFrom(item, branch, description.createdAt)))
    return { isNamed, isIts, hasName }
  }
  /** Whether another description names some work. Then it isn't what became of a branch in this one. */
  const isSpokenFor = (item, group) => {
    const twins = twinsOf(item)
    const names = new Set(twins.flatMap(({ branch, pull }) => [branch, pull?.branch]))
    return words.some((word) => word.group !== group && word.repositories.some((part) => part.name === item.repo && names.has(part.branch) && twins.some(meantBy(word, part).isIts)))
  }
  for (const [index, word] of words.entries()) {
    const { group, repositories, isEarlier } = word
    const { task, without } = group.description
    // Several changes can come from the same task folder. What's in there now is about the newest one.
    const isNow = task && !words.slice(0, index).some((newer) => newer.group.task === task)
    /** The work in each repository, whichever change has it. Without anything of a branch that somebody left, it's what's there now. */
    word.found = new Map(isEarlier ? group.found : [])
    group.found = word.found
    for (const { name, branch, what } of repositories) {
      if (isEarlier && without.includes(name)) continue
      const all = inRepo.get(name) ?? []
      const { isNamed, isIts, hasName } = meantBy(word, { name, branch })
      const findIn = (some) => {
        const its = some.filter(isIts)
        if (!hasName) its.sort((a, b) => Number(isUp(b.pull)) - Number(isUp(a.pull)) || b.pull.updatedAt - a.pull.updatedAt)
        const going = its.find((item) => (item.pull ? item.pull.state !== 'closed' : isUnknown(item) && (isEarlier || hasWork(item))))
        // In a task folder the agent can still rename the branch. Once the folder is gone, only the name is left.
        const here = isEarlier ? null : some.find((item) => isNow && item.place?.id === task && !isSpokenFor(item, group))
        const best = going ?? (isEarlier ? null : [here, ...its].find((item) => item && hasWork(item)) ?? here ?? its[0])
        if (!best) return []
        // Somebody can start again under the same name while the first pull request is open, or have one from their own copy too.
        const isNew = (item) => !isEarlier && !isNamed(best) && isFrom(best, branch) && isNamed(item) && !item.isLoose && hasWork(item)
        return [best, ...its.filter((item) => isFirst(item) && !twinsOf(best).includes(item) && (isFrom(item, branch) || isNew(item)))]
      }
      const free = findIn(all.filter((item) => !taken.has(item)))
      const known = free.length ? free : findIn(all)
      for (const item of free) add(group, item, 'described', what)
      // Several of them can name what nobody finds, and each one still needs it.
      if (!free.length && !isEarlier && (!known.length || isLost(known[0]))) lose(group, name, branch, 'described', what)
      if (known.length || !isEarlier) word.found.set(name, known.length ? known.flatMap(twinsOf) : [group.parts.at(-1)])
    }
  }
  groups.push(...new Set(words.map(({ group }) => group).filter(({ parts }) => parts.some(({ folder }) => folder))))

  for (const piece of pieces.filter(isFirst)) {
    if (taken.has(piece) || piece.place?.kind !== 'task') continue
    const inTask = groups.filter(({ task }) => task === piece.place.id)
    let group = inTask.find(({ parts }) => parts.some(({ branch }) => branch === piece.branch)) ?? inTask[0]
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
    const its = groups.find((group) => group.task && group.parts.some(({ place }) => place?.id === group.task && place.root && isSame(place.root, run.folder)))
    const inTask = groups.filter(({ task }) => its && task === its.task)
    // What's in a task folder can belong to another change: a pull request that somebody opened there.
    const there = [...mine, ...since].filter(({ place, folder }) => place?.kind === 'task' && isInside(folder, run.folder))
    let group = mostOf(inTask, mine) ?? mostOf(groups, there) ?? inTask[0] ?? mostOf(groups, mine) ?? (isOn ? describedBy(run, groups, since) : null)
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
  for (const piece of pieces.filter(isFirst)) {
    if (taken.has(piece) || piece.isLoose) continue
    if (piece.isAside) {
      const group = newGroup(`pull:${piece.pull.repo}#${piece.pull.number}`)
      add(group, piece, 'name')
      groups.push(group)
      continue
    }
    const isThere = ({ parts }, isIts) => parts.some((part) => isIts(part) && !isLost(part))
    // Two of Orca's tasks can use the same name for different things, so a name never adds to one. And a change only has
    // the same repository twice when somebody said so.
    const known = groups.filter((group) => !group.task && isThere(group, ({ branch }) => branch === piece.branch) && !isThere(group, ({ repo }) => repo === piece.repo))
    let group = known.length === 1 ? known[0] : byName.get(piece.branch)
    if (!group) {
      group = newGroup(`branch:${piece.branch}`)
      byName.set(piece.branch, group)
      groups.push(group)
    }
    add(group, piece, 'name')
  }

  for (const group of groups) {
    const { run } = group
    for (const commit of (run && approvedRound(run)?.commits) ?? []) {
      const name = nameOf(run, commit)
      if (name === null) group.elsewhere.push(wayFrom(run, commit, project))
      else if (!pieceOf(run, commit) && !group.parts.some(({ repo }) => repo === name)) lose(group, name, commit.branch, 'run')
    }
    group.places = group.parts
    group.parts = withoutCopies(group.parts.map((part) => ownWork(part, run)), project.here)
  }
  const rest = pieces.filter((piece) => !taken.has(piece) && !piece.isEmpty).map((piece) => ownWork(piece))
  const earlier = groups.flatMap(({ parts }) => parts).filter(({ fromBefore }) => fromBefore.length).map(earlierWork)
  /** The commit of a round that a part stands for. When that's nowhere, it's still about the same repository. */
  const isAbout = (run, commit, part) => {
    const piece = pieceOf(run, commit)
    return piece ? twinsOf(piece).some(({ id }) => id === part.id) : null
  }
  const commitOf = (part, { commits }, run) => commits.find((commit) => isAbout(run, commit, part)) ?? commits.find((commit) => isAbout(run, commit, part) === null && nameOf(run, commit) === part.repo)
  const orders = ordersIn(words, new Set(pieces.filter((piece) => !isLost(piece)).map(({ id }) => id)))
  const changes = []
  for (const group of groups) {
    const change = finish(group, project, commitOf, orders)
    if (change) changes.push(change)
    // There's nothing to see of it yet, but somebody is on it.
    else if (group.run && isRunning(group.run, now)) loose.push(group.run)
  }
  waitForOthers(changes, orders)
  // Somebody can have a workspace only to look at a pull request. Then the change is that one's.
  const isHere = changes.some((change) => change.isHere && change.parts.length)
  return { changes: changes.filter(({ parts, run }) => parts.length || run || !isHere), notOnABranch: [...rest, ...earlier].sort(byRepo), looseRuns: loose.sort((a, b) => b.createdAt - a.createdAt) }
}

/**
 * Orca makes another branch in another folder for somebody who wants to look at a pull request, or go on with it. It's
 * still the same pull request. The one with the branch that it comes from is the first, and one in a task folder.
 */
function twinsIn(pieces) {
  const twins = new Map()
  const rank = ({ branch, pull, place }) => Number(branch !== pull.branch) * 2 + Number(place?.kind !== 'task')
  for (const some of Map.groupBy(pieces.filter(({ pull }) => pull), ({ repo, pull }) => [repo, pull.repo, pull.number].join('\n')).values()) {
    if (some.length < 2) continue
    some.sort((a, b) => rank(a) - rank(b))
    for (const piece of some) twins.set(piece, some)
  }
  return twins
}

const isUp = ({ state }) => state === 'open' || state === 'draft'
/** Whether something has the open pull request that the person made from a branch, under whatever name it's here. */
const isFrom = ({ pull }, branch) => pull?.branch === branch && pull.isOwn && isUp(pull)
/**
 * The same for one that a program or somebody else opened, and for one that ended after somebody named the branch.
 * It's only the right one when nothing has that name itself.
 */
const wasFrom = ({ pull }, branch, since) => pull?.branch === branch && pull.isOurs && (isUp(pull) || pull.endedAt >= since)

/** Whether another part has the same pull request, and everything that's in this one. */
const isCopy = (part, other) => other !== part && part.pull && other.repo === part.repo && other.pull?.number === part.pull.number && other.pull.repo === part.pull.repo && !part.uncommitted && !part.busy && !part.problem && [...part.commits.map(({ id }) => id), ...part.otherCommits].every((id) => hasCommit(other, id))

/** Only one of them has to be there when a second one adds nothing: most of all the one that somebody has open. */
function withoutCopies(parts, here) {
  let kept = parts
  for (const part of [...parts].sort((a, b) => Number(isIn(a, here)) - Number(isIn(b, here)) || parts.indexOf(b) - parts.indexOf(a))) if (kept.some((other) => isCopy(part, other))) kept = kept.filter((item) => item !== part)
  return kept
}

/**
 * The name of the repository that a commit of a run is in, or null when that one isn't in this project. A run knows
 * folders, from where it was started.
 * @param {(folder: string) => string | null | undefined} repoAt The name of the repository in a folder. Null when
 *   it's from somewhere else, and undefined when there's nothing anymore. Then the way there is all that's left.
 */
export function repoOf(run, commit, repoAt, project) {
  const name = repoAt(join(run.folder, commit.repo))
  return name === undefined ? wayFrom(run, commit, project) : name
}

function wayFrom(run, { repo }, project) {
  const folder = join(run.folder, repo)
  return (isInside(folder, project.folder) ? wayTo(folder, project.folder) : repo) || basename(folder)
}

const byRepo = (a, b) => (a.repo === b.repo ? 0 : a.repo < b.repo ? -1 : 1)

const newGroup = (id, more = {}) => ({ id, task: null, description: null, run: null, elsewhere: [], ...more, parts: [] })

/** Whether there's anything to see or to finish. */
const hasWork = ({ isEmpty, pull, busy }) => !isEmpty || Boolean(pull ?? busy)
/** Without an answer, it can still have a pull request. */
const isUnknown = ({ github }) => ['asking', 'unknown', 'unreadable'].includes(github)
/** Somebody named it, but it has no branch and no pull request, and nothing says that it was merged. */
const isLost = (part) => part.isAway && !hasWork(part) && !isUnknown(part)
/** Whether it's work in a folder, and not the one of another project there. */
export const isIn = ({ folder, place }, here) => Boolean(place) && !place.elsewhere && isInside(folder, here)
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

/** It was merged into the branch of another pull request, and that one isn't merged. Nobody else has the work yet. */
export const isHalfway = (pull) => pull?.state === 'merged' && ['open', 'over'].includes(pull.onward?.state)
const isMerged = ({ pull, isEmpty, uncommitted, notInPull }) => pull?.state === 'merged' && !isHalfway(pull) && !uncommitted && (isEmpty || !notInPull)
/** What a task did on main is where it belongs once it's pushed, or right away without a remote. */
const isLanded = ({ hasLanded, isOver, pushed, notPushed, github }) => hasLanded || (isOver && (pushed ? notPushed === 0 : github === 'local'))
const isClosed = ({ pull, uncommitted, notInPull }) => pull?.state === 'closed' && !uncommitted && !notInPull
/** Whether there's something left to do for a part, as far as anybody knows. */
export const isOpen = (part) => !part.isMerged && !part.isClosed && !part.isLost

/**
 * What has to be merged before what. The newest word about two of them is the one that counts, also when it says that
 * they don't need each other. A newer description can have only one of them: then the other one still has to go first,
 * because nobody said that it doesn't.
 * @param {object[]} words What somebody said, the newest first.
 * @param {Set<string>} isThere The IDs of all work that somebody finds.
 * @returns {{ from: object, id: string, first: string, repo: string }[]} `from` is the group whose description says so.
 */
function ordersIn(words, isThere) {
  const orders = []
  const before = new Map()
  const goesBefore = (first, id, seen = new Set()) => [...(before.get(id) ?? [])].some((other) => other === first || (!seen.has(other) && seen.add(other) && goesBefore(first, other, seen)))
  const newer = []
  for (const { group, repositories, isEarlier, found } of words) {
    // When something is in there for another reason, that's a guess. The order counts all the same.
    const guessed = isEarlier ? [] : group.parts.filter(({ how }) => how !== 'described')
    const idsOf = (name) => [...(found.get(name) ?? []), ...guessed.filter(({ repo }) => repo === name)].map(({ id }) => id)
    const names = repositories.map(({ name }) => name)
    const word = { names, ids: new Set(names.flatMap(idsOf)), without: isEarlier ? [] : group.description.without }
    const isSaid = (id, first, repo) => newer.some((other) => other.ids.has(id) && (other.ids.has(first) || other.without.includes(repo) || (!isThere.has(first) && other.names.includes(repo))))
    for (const { name, after } of repositories) for (const repo of after) for (const id of idsOf(name)) for (const first of idsOf(repo)) {
      // When two of them want it the other way around, the newer one is right.
      if (id === first || isSaid(id, first, repo) || (newer.length && goesBefore(id, first))) continue
      before.set(id, (before.get(id) ?? new Set()).add(first))
      orders.push({ from: group, id, first, repo })
    }
    newer.push(word)
  }
  return orders
}

function finish(group, project, commitOf, orders) {
  const { description, run } = group
  const round = run && approvedRound(run)
  const last = run?.rounds.at(-1)
  const ids = new Set(group.parts.map(({ id }) => id))
  const inHere = Map.groupBy(orders.filter(({ id, first }) => ids.has(id) && ids.has(first)), ({ id }) => id)
  const all = group.parts.map((part) => ({
    ...part,
    /** The IDs of the parts that have to be merged before this one. */
    after: (inHere.get(part.id) ?? []).map(({ first }) => first),
    /**
     * What goes before it too, although it's in another change by now, see `waitForOthers`. And what was merged of
     * that, but not into a branch where work belongs in the end.
     */
    before: [],
    mergedAside: [],
    isMerged: isMerged(part) || isLanded(part),
    isClosed: isClosed(part),
    isLost: isLost(part),
    approval: round ? standingOf(part, commitOf(part, round, run)) : null
  }))
  // Somebody has to say so before a repository that was named or approved is out.
  const isNamed = ({ how, approval, repo }) => how === 'described' || (approval?.commit && !description?.without.includes(repo))
  let parts = all.filter((part) => hasWork(part) || isNamed(part))
  // Nothing of it is left at all.
  if (parts.every((part) => part.isLost)) parts = []
  // A repository from somewhere else belongs to the original folder too, although it isn't in it.
  const isOriginal = !project.isTask && isSame(project.here, project.folder)
  const isHere = group.places.some((part) => isIn(part, project.here) || (isOriginal && part.place?.kind === 'original'))
  const place = placeOf(group.parts)
  // Where nobody did anything yet, there's nothing to show. But Orca shows the workspace that's open already.
  if (!parts.length && !(place?.root && isSame(place.root, project.here))) return null
  // Without a word about the order, any of the others can need it.
  const isNeeded = ({ id }) => parts.some(isOpen) && (!parts.some(({ after }) => after.length) || parts.some(({ after }) => after.includes(id)))
  const twiceIn = ({ id, repo, branch, pull }) => {
    const others = parts.filter((other) => other.repo === repo && other.id !== id)
    return !others.length ? null : pull && others.some((other) => other.branch === branch) ? 'pull' : 'branch'
  }
  parts = parts.map((part) => ({ ...part, twice: twiceIn(part), isMissed: part.isLost && (Boolean(part.approval?.commit) || isNeeded(part)) }))
  const steps = stepsOf(parts)
  parts.sort((a, b) => steps.get(a.id) - steps.get(b.id) || byRepo(a, b) || (a.id < b.id ? -1 : 1))
  return {
    id: group.id,
    task: group.task,
    /** The folder of that task, as long as something is in there. */
    home: group.places.map((part) => part.place).find((item) => item && item.id === group.task) ?? null,
    title: description?.title ?? run?.title ?? null,
    why: description?.why ?? null,
    by: description?.by ?? null,
    parts: parts.map((part) => ({ ...part, step: steps.get(part.id) })),
    // Only what somebody said is an order. Without that, nobody knows which one goes first.
    hasOrder: parts.some(({ after }) => parts.some(({ id }) => after.includes(id))),
    isGuess: parts.length > 1 && parts.some(({ how }) => how === 'name' || how === 'since'),
    untouched: group.parts.filter((part) => !part.isAway && !parts.some(({ repo }) => repo === part.repo)).map(({ repo }) => repo),
    run,
    isApproved: Boolean(round),
    /** What the approval is about too, although it isn't in this project. */
    elsewhere: group.elsewhere,
    /** The reviewers had the last word and it was no, until somebody changes something or takes it as it is. */
    isUndecided: run?.status === 'needs-human' && !parts.some((part) => part.isMerged || part.pull?.state === 'open' || (last && standingOf(part, commitOf(part, last, run)).state === 'changed')),
    isFinished: parts.length > 0 && !parts.some((part) => isOpen(part) || part.isMissed),
    isHere,
    place,
    changedAt: Math.max(0, ...parts.map(({ changedAt, pull }) => Math.max(changedAt ?? 0, pull?.endedAt ?? 0))) || null
  }
}

/** Puts together what waits for something in another change. */
function waitForOthers(changes, orders) {
  const known = new Map(changes.flatMap((change) => change.parts.filter(({ isLost }) => !isLost).map((part) => [part.id, { change, part }])))
  for (const { from, id, first, repo } of orders) {
    const [mine, other] = [known.get(id), known.get(first)]
    const part = other?.part ?? from.parts.find((item) => item.id === first)
    // Its own change says it when nobody finds something.
    if (!mine || !part || mine.change === other?.change || (!other && mine.change.id === from.id)) continue
    if (other?.part.isMerged) {
      if (other.part.pull?.onward) mine.part.mergedAside.push(other.part)
      continue
    }
    // What somebody closed doesn't come anymore, so nothing is too soon for it.
    mine.part.before.push({ repo, branch: part.branch, change: other?.change.title ?? from.description.title, pull: part.pull, isLost: isLost(part), isMissing: Boolean(other) && isOpen(part) && isMissing(part) })
  }
  for (const change of changes) change.isFinished &&= !change.parts.some((part) => part.isMerged && part.before.some((other) => other.isMissing))
}

/** Where to go to work on it: the only place that all of it is in, or none when it's in several. */
function placeOf(parts) {
  const places = parts.map(({ place }) => place).filter(Boolean)
  return places.length && places.every(({ id }) => id === places[0].id) ? places[0] : null
}

/**
 * How many others have to go before each part, counted in steps, by its ID. Two with the same number can go
 * in at the same time.
 */
export function stepsOf(parts) {
  const steps = new Map()
  const stepOf = ({ id, after }) => {
    if (!steps.has(id)) steps.set(id, 1 + Math.max(0, ...parts.filter((part) => after.includes(part.id)).map(stepOf)))
    return steps.get(id)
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
  // Without a word about that commit, nobody knows what they looked at.
  return { state: isCurrent ? 'current' : 'changed', commit: commit.id, isPartial, isUnsure: !commit.base, isInPull }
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
  if (!pull) return [...found, { local: 'no-remote', elsewhere: 'not-on-github', known: 'no-pull', asking: 'asking', unreadable: 'unreadable' }[part.github] ?? 'no-answer']
  if (pull.state === 'closed') return [...found, 'closed']
  // What came after the merge needs a new one.
  if (pull.state === 'merged') return part.notInPull ? [...found, 'no-pull'] : isHalfway(pull) ? [...found, 'halfway'] : found
  if (pull.onward?.state === 'over') found.push('into-over')
  if (part.notInPull) found.push('not-pushed')
  if (part.onlyInPull || part.notInPull === null) found.push('not-here')
  else if (!part.isIntoHere) found.push(part.isMixed ? 'mixed' : 'into-not-here')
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
  if (!found.length && part.alsoIn) found.push('also-elsewhere')
  return found
}

/** What has to be merged before this one in the same change, and isn't yet. */
export const waitsFor = (part, parts) => parts.filter((other) => part.after.includes(other.id) && !other.isMerged)

/** Whether something surely isn't in yet. Only GitHub knows what was merged there, and new work after a merge is another story. */
const isMissing = ({ isMerged, isLost, github, pull }) => !isMerged && !isLost && (pull?.state !== 'merged' || isHalfway(pull)) && (github === 'local' || (github === 'known' && !pull?.isOld && !pull?.onward?.pull?.isOld))

/** What this one needs, and surely isn't in yet. */
export const missingFor = (part, parts) => [...parts.filter((other) => part.after.includes(other.id) && isMissing(other)), ...part.before.filter((other) => other.isMissing)]

/** What was merged although something it needs wasn't. */
export const mergedTooSoon = ({ parts }) => parts.filter((part) => part.isMerged && missingFor(part, parts).length)

/** What was closed without a merge although something else still waits for it. */
export const closedTooSoon = ({ parts }) => parts.filter((part) => part.isClosed && parts.some((other) => isOpen(other) && other.after.includes(part.id)))

/** The ones whose turn it is. Whether they can be merged is another question, see `obstacles`. */
export const nextInOrder = ({ parts }) => parts.filter((part) => isOpen(part) && !part.before.length && !waitsFor(part, parts).length)
