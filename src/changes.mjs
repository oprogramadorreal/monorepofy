// Puts pieces of work from different repositories together into changes. A change is one thing that
// somebody wanted done, however many repositories it took. This asks nobody: it only reads what the
// other files found out.
import { basename, join } from 'node:path'
import { approvedRound, changedSince, earlierIn, hasWord, isRunning } from './collab.mjs'
import { byPath, isInside, isSame, namesOf, wayTo } from './paths.mjs'
import { hadCommit, hasCommit, lostPiece, separate } from './work.mjs'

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
 * What was reviewed together can be in several changes, because somebody described them apart. Each of them knows about
 * the review then, see `reviewsOf`.
 *
 * A newer description of the same work replaces an older one, and then the older change remembers where it went, see
 * `movedFrom`. For what that one said about the order, see `ordersIn`.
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
  /** The work in a repository that has a name: its branch here, or the one that its pull request comes from. */
  const workCalled = finderOf(pieces, ({ repo, branch, pull }) => [[repo, branch], [repo, pull?.branch]])
  const nameOf = (run, commit) => repoOf(run, commit, repoAt, project)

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
      if (piece.isAside || piece.branch !== commit.branch) return false
      // On a branch that they share, each task has a piece of its own.
      if (piece.task || (run.staysOnBranch && piece.isLoose)) return piece.task === run.id
      // Somewhere else, it can be something new with the same name.
      return !piece.place || isSame(piece.folder, folder)
    })
    const there = named.filter((piece) => !isLost(piece))
    // Somebody can have moved the commit to another branch, or it's only in a pull request. That says more than a name.
    return there.find((piece) => piece.task === run.id || hadCommit(piece, commit.id)) ?? closestTo(commit.id, all) ?? there[0] ?? named[0] ?? null
  }

  /**
   * What each description says, and what it said before about other branches. `found` is the work in each repository,
   * whichever change has it, and `left` what an agent left there without a pull request. `later` is what it went on with,
   * and `named` all that it found by any of its words so far.
   */
  const words = descriptions.toSorted((a, b) => b.updatedAt - a.updatedAt).flatMap((description) => {
    const [group, named] = [newGroup(`described:${description.id}`, { description, task: description.task }), new Set()]
    return [description, ...description.earlier].map(({ repositories }, index) => ({ group, repositories, isEarlier: index > 0, named, found: new Map(), left: new Map(), later: new Map() }))
  })
  /** The same for each repository, the newest first. Who says something about one of them says nothing about the others. */
  const said = words.flatMap((word) => word.repositories.map((part) => ({ ...part, word }))).sort((a, b) => b.at - a.at)
  const saidAbout = finderOf(said, ({ name, branch, goesTo }) => [[name, branch], [name, goesTo]])
  /** What somebody meant with the name of a branch: whether any work is `isIts`, and whether something `hasName` itself. */
  const meantBy = ({ word: { group: { description } }, name, branch, goesTo, at }) => {
    // A new workspace can have the name of something that's long over.
    const isNewer = (item) => twinsOf(item).some((twin) => twin.branch === branch && twin.place?.kind === 'task' && twin.place.id !== description.task && twin.startedAt > at)
    const isNamed = (item) => !item.isAside && item.branch === branch && !isNewer(item)
    const all = workCalled([name, branch], [name, goesTo])
    const hasName = all.some(isNamed)
    // The branch can have another name in a workspace that somebody made for its pull request, or on GitHub.
    const isIts = (item) => isNamed(item) || (!isNewer(item) && (hasName ? isFrom(item, branch) : [branch, goesTo].some((called) => called && wasFrom(item, called, description.createdAt))))
    return { isNamed, isIts, hasName, its: all.filter(isIts) }
  }
  /** Whether another description names some work. Then it isn't what became of a branch in this one. */
  const isSpokenFor = (item, group) => {
    const twins = twinsOf(item)
    return saidAbout(...twins.flatMap(({ repo, branch, pull }) => [[repo, branch], [repo, pull?.branch]])).some((part) => part.word.group !== group && twins.some(meantBy(part).isIts))
  }
  // Several changes can come from the same task folder. What's in there now is about the newest one.
  const newestIn = new Map(words.toReversed().map(({ group }) => [group.task, group]))
  for (const part of said) {
    const { word, name, branch, what } = part
    const { group, isEarlier } = word
    if (isEarlier && isTakenOut(group, name)) continue
    const { isNamed, hasName, its: all } = meantBy(part)
    const findIn = (isRight) => {
      const its = all.filter(isRight)
      if (!hasName) its.sort((a, b) => Number(isUp(b.pull)) - Number(isUp(a.pull)) || b.pull.updatedAt - a.pull.updatedAt)
      const going = its.find((item) => (item.pull ? item.pull.state !== 'closed' : isUnknown(item) && (isEarlier || hasWork(item))))
      // In a task folder the agent can still rename the branch. Once the folder is gone, only the name is left.
      const isNow = !isEarlier && group.task && newestIn.get(group.task) === group
      const here = isNow ? inRepo.get(name)?.find((item) => isRight(item) && item.place?.id === group.task && !isSpokenFor(item, group)) : null
      const best = going ?? (isEarlier ? null : [here, ...its].find((item) => item && hasWork(item)) ?? here ?? its[0])
      if (!best) return []
      // Somebody can start again under the same name while the first pull request is open, or have one from their own copy too.
      const isNew = (item) => !isEarlier && !isNamed(best) && isFrom(best, branch) && isNamed(item) && !item.isLoose && hasWork(item)
      return [best, ...its.filter((item) => isFirst(item) && !twinsOf(best).includes(item) && (isFrom(item, branch) || isNew(item)))]
    }
    const free = findIn((item) => !taken.has(item))
    const known = free.length ? free : findIn(() => true)
    for (const item of free) add(group, item, 'described', what)
    // Several of them can name what nobody finds, and each one still needs it.
    if (!free.length && !isEarlier && (!known.length || isLost(known[0]))) lose(group, name, branch, 'described', what)
    // Somebody can also have merged it by hand since then. And an agent that still names a branch didn't leave it.
    const its = known.length ? known.flatMap(twinsOf) : isEarlier ? all.filter((item) => isLanded(item) || word.named.has(item)) : [group.parts.at(-1)]
    for (const item of its) word.named.add(item)
    if (its.length) word.found.set(name, its)
    // It was about the pull request that the branch had then, and that one can be on its own by now.
    const had = its.length ? workCalled([name, part.goesTo]).filter((item) => !its.includes(item) && isStillFrom(item, part.goesTo)) : all.filter((item) => !item.isLoose && hasWork(item))
    word.left.set(name, had)
  }
  words.forEach((word, index) => {
    if (word.isEarlier) word.later = new Map([...words[index - 1].later, ...words[index - 1].found])
  })
  const described = [...new Set(words.map(({ group }) => group))]
  groups.push(...described.filter(({ parts }) => parts.some(({ folder }) => folder)))

  for (const piece of pieces.filter(isFirst)) {
    if (taken.has(piece) || piece.place?.kind !== 'task') continue
    const inTask = groups.filter(({ task }) => task === piece.place.id)
    let group = inTask.find(({ parts }) => parts.some(({ branch }) => branch === piece.branch)) ?? inTask[0]
    if (!group) groups.push((group = newGroup(piece.place.id, { task: piece.place.id })))
    add(group, piece, 'task')
  }

  /** The change that most of a task is in. */
  const mainOf = new Map()
  for (const run of runs) {
    // The newest round says what the task is about now. Older ones can have had other repositories.
    const reviewed = new Set((run.rounds.at(-1)?.commits ?? []).map((commit) => pieceOf(run, commit)).filter(Boolean))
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
    if (!group) continue
    for (const piece of mine) if (!taken.has(piece)) add(group, piece, 'run')
    for (const piece of since) if (!taken.has(piece)) add(group, piece, 'since')
    mainOf.set(run, group)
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

  const groupOf = new Map(groups.flatMap((group) => group.parts.filter(({ folder }) => folder).map(({ id }) => [id, group])))
  /** What each description names although another change has it by now, because somebody described it there. */
  const movedFrom = new Map(words.filter(({ isEarlier }) => !isEarlier).map(({ group, found }) => [group, [...found].flatMap(([repo, items]) => {
    const home = isLost(items[0]) ? group : groupOf.get(items[0].id)
    return home && home !== group ? [{ repo, home, ids: items.map(({ id }) => id) }] : []
  })]))
  const reviews = reviewsOf(runs, { groups, described, mainOf, movedFrom, now, homeOf: (run, commit) => groupOf.get(pieceOf(run, commit)?.id) })
  const earlier = []
  for (const group of groups) {
    const its = reviews.get(group) ?? []
    // The newest one is what counts, unless it ended without a word. The others are history.
    const review = (group.review = its.find((item) => hasWord(item, now)) ?? its[0] ?? null)
    group.title = group.description?.title ?? [review, ...its].find((item) => item?.isMain)?.run.title ?? null
    for (const commit of (review && approvalIn(review)?.commits) ?? []) {
      const name = nameOf(review.run, commit)
      if (name === null) group.elsewhere.push(wayFrom(review.run, commit, project))
      else if (review.isMain && !pieceOf(review.run, commit) && !group.parts.some(({ repo }) => repo === name)) lose(group, name, commit.branch, 'run')
    }
    const run = review?.run
    group.places = group.parts
    const own = group.parts.map((part) => ownWork(part, run))
    // They're somewhere, also when another part stands for this one.
    earlier.push(...own.filter(({ fromBefore }) => fromBefore.length).map(earlierWork))
    group.parts = withoutCopies(own, project)
  }
  const rest = pieces.filter((piece) => !taken.has(piece) && !piece.isEmpty).map((piece) => ownWork(piece))
  /** The commit of a round that a part stands for. When that's nowhere, it's still about the same repository. */
  const isAbout = (run, commit, part) => {
    const piece = pieceOf(run, commit)
    return piece ? twinsOf(piece).some(({ id }) => id === part.id) : null
  }
  const commitOf = (part, { commits }, run) => commits.find((commit) => isAbout(run, commit, part)) ?? commits.find((commit) => isAbout(run, commit, part) === null && nameOf(run, commit) === part.repo)
  for (const group of groups) group.shown = shownOf(group, commitOf)
  /** What a round was for too, next to what somebody sees of a change: in which other one it is now, and what became of it. */
  const alsoFor = (parts, { commits }, run) => {
    const own = new Set(parts.map((part) => commitOf(part, { commits }, run)))
    return commits.filter((commit) => !own.has(commit) && nameOf(run, commit) !== null).map((commit) => {
      const piece = pieceOf(run, commit)
      const other = groupOf.get(piece?.id)
      const isIts = ({ id }) => isAbout(run, commit, { id })
      // Without what nobody sees, and as the reviewers saw it.
      const shown = other ? other.places.filter((part) => isIts(part) && other.shown.some(({ id }) => id === part.id)) : [piece].filter(Boolean)
      const states = shown.map((part) => becameOf(ownWork(part, run), commit))
      const state = ['changed', 'unknown', 'gone', 'same'].find((name) => states.includes(name)) ?? 'gone'
      return { repo: nameOf(run, commit), change: state === 'gone' ? null : (other?.title ?? homeIn(other)?.name ?? null), state }
    })
  }
  // Nobody sees a copy that adds nothing. What goes before it goes before the other one too.
  const copies = new Set(groups.flatMap(({ places, parts }) => places.filter(({ id }) => !parts.some((part) => part.id === id)).map(({ id }) => id)))
  const orders = ordersIn(words, new Set(pieces.filter((piece) => !isLost(piece)).map(({ id }) => id))).filter(({ id, first }) => !copies.has(id) && !copies.has(first))
  /** What goes right before each part, wherever that is now. */
  const firstsOf = Map.groupBy(orders, ({ id }) => id)
  const changeOf = new Map()
  /** The tasks that somebody sees something of. */
  const seen = new Set()
  for (const group of groups) {
    const change = finish(group, project, { commitOf, alsoFor, firstsOf })
    if (!change) continue
    changeOf.set(group, change)
    for (const { run } of reviews.get(group) ?? []) seen.add(run.id)
  }
  for (const [group, change] of changeOf) change.moved = (movedFrom.get(group) ?? []).flatMap(({ repo, home, ids }) => {
    const part = changeOf.get(home)?.parts.find(({ id }) => ids.includes(id))
    return part ? [{ repo, branch: part.branch, change: home.title, slug: part.slug, pull: part.pull, isMerged: part.isMerged }] : []
  })
  const changes = [...changeOf.values()]
  waitForOthers(changes, firstsOf)
  // Somebody can have a workspace only to look at a pull request. Then the change is that one's.
  const isHere = changes.some((change) => change.isHere && change.parts.length)
  // There's nothing to see of the others yet, but somebody is on them.
  const looseRuns = runs.filter((run) => isRunning(run, now) && !seen.has(run.id)).sort((a, b) => b.createdAt - a.createdAt)
  return { changes: changes.filter(({ parts, run }) => parts.length || run || !isHere), notOnABranch: [...rest, ...earlier].sort(byRepo), looseRuns }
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

/** Finds things by any of the names that they have, without looking at all of them every time. */
function finderOf(items, namesOf) {
  const [found, keyOf] = [new Map(), (name) => name.join('\n')]
  for (const item of items) for (const key of new Set(namesOf(item).filter((name) => name.every(Boolean)).map(keyOf))) {
    if (!found.has(key)) found.set(key, [])
    found.get(key).push(item)
  }
  return (...names) => [...new Set(names.flatMap((name) => found.get(keyOf(name)) ?? []))]
}

/**
 * The work that a commit is from, whatever it's called by now. Branches can be on top of each other, and then the right
 * one ends there, or has the least next to it.
 */
function closestTo(id, pieces) {
  const isEnd = ({ head, pull }) => head === id || pull?.head === id
  const sizeOf = (piece) => (isEnd(piece) ? 0 : piece.commits.length + piece.otherCommits.length)
  return pieces.filter((piece) => !piece.isLoose && (hasCommit(piece, id) || piece.pull?.head === id)).sort((a, b) => sizeOf(a) - sizeOf(b))[0]
}

const isUp = ({ state }) => state === 'open' || state === 'draft'
/** Whether something has the open pull request that the person made from a branch, under whatever name it's here. */
const isFrom = ({ pull }, branch) => pull?.branch === branch && pull.isOwn && isUp(pull)
/** The same for one from where the branch was on GitHub when somebody described it, whoever opened that. */
const isStillFrom = ({ pull }, goesTo) => pull?.branch === goesTo && pull.isOurs && isUp(pull)
/**
 * The same for one that a program or somebody else opened, and for one that ended after somebody named the branch.
 * It's only the right one when nothing has that name itself.
 */
const wasFrom = ({ pull }, branch, since) => pull?.branch === branch && pull.isOurs && (isUp(pull) || pull.endedAt >= since)

/** Whether another part has the same pull request, and everything that's in this one. */
const isCopy = (part, other) => other !== part && part.pull && other.repo === part.repo && other.pull?.number === part.pull.number && other.pull.repo === part.pull.repo && !part.uncommitted && !part.busy && !part.problem && [...part.commits.map(({ id }) => id), ...part.otherCommits].every((id) => hasCommit(other, id))

/** Only one of them has to be there when a second one adds nothing: most of all the one that somebody has open. */
function withoutCopies(parts, project) {
  let kept = parts
  for (const part of [...parts].sort((a, b) => Number(isAt(a, project)) - Number(isAt(b, project)) || parts.indexOf(b) - parts.indexOf(a))) if (kept.some((other) => isCopy(part, other))) kept = kept.filter((item) => item !== part)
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

const newGroup = (id, more = {}) => ({ id, task: null, description: null, elsewhere: [], ...more, parts: [] })
/** The folder of its task, as long as something is in there. */
const homeIn = (group) => group?.places.map(({ place }) => place).find((place) => place && place.id === group.task) ?? null
/** Whether somebody said that a repository isn't part of it after all. */
const isTakenOut = ({ description }, repo) => Boolean(description?.without.some(({ name }) => name === repo))

/** Whether there's anything to see or to finish. */
const hasWork = ({ isEmpty, pull, busy }) => !isEmpty || Boolean(pull ?? busy)
/** Without an answer, it can still have a pull request. */
const isUnknown = ({ github }) => ['asking', 'unknown', 'unreadable'].includes(github)
/** Somebody named it, but it has no branch and no pull request, and nothing says that it was merged. */
const isLost = (part) => part.isAway && !hasWork(part) && !isUnknown(part)
/**
 * Whether somebody works on it right where this project is open, and not on another project in there. A repository from
 * somewhere else belongs to the original folder too, although it isn't in it. But in a group, each one is its own place.
 */
export const isAt = ({ folder, place }, { folder: home, here, isTask, isGroup }) => Boolean(place) && !place.elsewhere && (isGroup ? isSame(folder, here) : isInside(folder, here) || (!isTask && isSame(here, home) && place.kind === 'original'))
/** Whether all of it was there before the task. */
const isAllEarlier = (piece, run) => !piece.commits.length && piece.uncommitted > 0 && piece.uncommitted === earlierIn(piece, run).length

/** A piece of work without the files that were there before the task. They're somebody else's. */
function ownWork(piece, run) {
  const earlier = earlierIn(piece, run)
  /** What isn't committed, against the last commit. The rest of `files` starts where the branch does. Null when Git can't say. */
  const loose = piece.uncommitted ? piece.sinceHead : []
  if (!earlier.length) return { ...piece, loose, fromBefore: [] }
  const names = new Set(earlier.flatMap(namesOf))
  const isTheirs = (file) => file.isLoose && namesOf(file).some((name) => names.has(name))
  const kept = piece.files.filter((file) => !isTheirs(file))
  // What a commit does with the same file is still part of the work.
  const isThere = new Set(kept.flatMap(namesOf))
  const files = [...kept, ...piece.inCommits.filter(({ path }) => !isThere.has(path))].sort(byPath)
  return {
    ...piece,
    files,
    loose: loose && loose.filter((file) => !isTheirs(file)),
    fromBefore: (piece.sinceHead ?? piece.files).filter(isTheirs),
    uncommitted: piece.uncommitted - earlier.length,
    conflicts: piece.conflicts - earlier.filter(({ isConflict }) => isConflict).length,
    isEmpty: !files.length && !piece.commits.length
  }
}

/** And those files, which are still as loose as they were. */
const earlierWork = (part) => ({ ...separate(part, 'files from before'), how: null, task: null, pull: null, base: part.head, commits: [], otherCommits: [], inCommits: [], files: part.fromBefore, loose: part.sinceHead && part.fromBefore, uncommitted: part.fromBefore.length, fromBefore: [], isFromBefore: true, isEmpty: false })

/** What the lead of a running task described since that started, the last one first. */
function saidBy(run, groups) {
  const saidAt = ({ description }) => description?.chats.find(({ id }) => id === run.chat)?.at ?? -Infinity
  return groups.filter((group) => saidAt(group) >= run.createdAt).sort((a, b) => saidAt(b) - saidAt(a))
}

/**
 * The one of these that the task is about most of all. Orca tells which chat wrote a description, but not for
 * every agent. Then it takes most of what the task changed so far.
 */
function describedBy(run, groups, since) {
  const own = saidBy(run, groups)
  if (own.length) return mostOf(own, since) ?? own[0]
  const best = mostOf(groups.filter(({ description }) => description && !description.chats.length), since)
  return best && countOf(best, since) * 2 > since.length ? best : null
}

/**
 * Every task that says something about a change, in the same order as before: the one that most of its work is in, and
 * each one that reviewers saw some of. That can have been in an earlier round only. While a task is going on, it's also
 * what the lead described, wherever that is by now, and then no reviewer has seen it yet.
 * @param {{ groups: object[], described: object[], mainOf: Map<object, object>, movedFrom: Map<object, { home: object }[]>, now: number, homeOf: (run: object, commit: object) => object | undefined }} found
 *   `described` are the ones with a description, also when nothing is left in there. `homeOf` says in which change a
 *   commit is that somebody reviewed.
 * @returns {Map<object, { run: object, rounds: object[], isMain: boolean }[]>} By the change. `rounds` are about that one.
 */
function reviewsOf(runs, { groups, described, mainOf, movedFrom, now, homeOf }) {
  const [found, isThere] = [new Map(), new Set(groups)]
  for (const run of runs) {
    const main = mainOf.get(run)
    const rounds = new Map()
    for (const round of run.rounds) for (const commit of round.commits) {
      const group = homeOf(run, commit)
      if (group) rounds.set(group, (rounds.get(group) ?? new Set()).add(round))
    }
    if (main) rounds.set(main, run.rounds)
    const named = isRunning(run, now) ? saidBy(run, described).flatMap((group) => [group, ...movedFrom.get(group).map(({ home }) => home)]) : []
    for (const group of named) if (isThere.has(group) && !rounds.has(group)) rounds.set(group, [])
    for (const [group, some] of rounds) found.set(group, [...(found.get(group) ?? []), { run, rounds: [...some], isMain: group === main }])
  }
  return found
}

/** The round with the approval, when that was about this change. */
const approvalIn = ({ run, rounds }) => rounds.find((round) => round === approvedRound(run))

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
 * because nobody said that it doesn't. And who says something new without a word about the order doesn't change that.
 * @param {object[]} words What somebody said, see `groupWork`.
 * @param {Set<string>} isThere The IDs of all work that somebody finds.
 * @returns {{ from: object, id: string, first: string, repo: string }[]} `from` is the group whose description says so.
 */
function ordersIn(words, isThere) {
  const idsOf = (items = []) => items.map(({ id }) => id)
  const all = words.map(({ group, repositories, isEarlier, found, left, later }, index) => {
    // When something is in there for another reason, that's a guess. And without anything of a branch that somebody
    // left, what was said about it is most likely about the next one.
    const guessedFor = (name) => (!isEarlier ? group.parts.filter(({ how, repo }) => how !== 'described' && repo === name) : found.has(name) ? [] : later.get(name))
    // What somebody left needs the same as before. But nobody needs that one.
    const parts = new Map(repositories.map(({ name, after, at, orderAt }) => [name, { after, at, orderAt, needed: idsOf(found.get(name)), left: idsOf(left.get(name)), guessed: idsOf(guessedFor(name)) }]))
    return { index, group, parts, partOf: new Map([...parts.values()].flatMap((part) => [...part.needed, ...part.left].map((id) => [id, part]))), outAt: new Map(isEarlier ? [] : group.description.without.map(({ name, at }) => [name, at])) }
  })
  /** Every word that names some work, by the ID of that. */
  const wordsOn = Map.groupBy(all.flatMap((word) => [...word.partOf.keys()].map((id) => ({ id, word }))), ({ id }) => id)
  const wanted = all.flatMap((word) => [...word.parts.values()].flatMap(({ after, at, needed, left, guessed }) => after.filter((repo) => word.parts.has(repo)).flatMap((repo) => {
    const other = word.parts.get(repo)
    const pairs = (ids, firsts, isGuess) => ids.flatMap((id) => firsts.filter((first) => first !== id).map((first) => ({ id, first, repo, word, at: Math.max(at, other.at), isGuess })))
    const own = [...needed, ...left]
    return [...pairs(own, other.needed, false), ...pairs(own, other.guessed, true), ...pairs(guessed, [...other.needed, ...other.guessed], true)]
  })))
  /**
   * Whether somebody said something newer: what this one waits for, next to the other one or after taking that out. Or
   * there's something else in the place of the other one.
   */
  const isOver = ({ id, first, repo, word, at, isGuess }) => (wordsOn.get(id) ?? []).some(({ word: other }) => {
    if (other === word) return false
    const its = other.partOf.get(id)
    const isNewer = (time) => time > at || (time === at && other.index < word.index)
    if (other.partOf.has(first)) return isGuess || isNewer(its.orderAt)
    if (other.outAt.has(repo)) return isNewer(Math.max(its.orderAt, other.outAt.get(repo)))
    return !isThere.has(first) && other.parts.has(repo) && isNewer(Math.max(its.at, other.parts.get(repo).at))
  })
  const before = new Map()
  const goesBefore = (first, id, seen = new Set()) => [...(before.get(id) ?? [])].some((other) => other === first || (!seen.has(other) && seen.add(other) && goesBefore(first, other, seen)))
  // A guess is only good for what nobody said anything about. When two of them want it the other way around, the newer
  // one is right.
  return wanted.sort((a, b) => Number(a.isGuess) - Number(b.isGuess) || b.at - a.at || a.word.index - b.word.index).flatMap((order) => {
    const { id, first, repo, word } = order
    if (before.get(id)?.has(first) || isOver(order) || goesBefore(id, first)) return []
    before.set(id, (before.get(id) ?? new Set()).add(first))
    return [{ from: word.group, id, first, repo }]
  })
}

/**
 * What goes before a part among some others, by their IDs. When something goes in between that isn't one of them, this
 * goes on with what that one needs: an agent can have described it with something else by now.
 */
function goesBefore(part, others, firstsOf) {
  const [found, seen] = [new Set(), new Set([part.id])]
  const look = (at) => {
    for (const { first } of firstsOf.get(at) ?? []) {
      if (seen.has(first)) continue
      seen.add(first)
      if (others.has(first)) found.add(first)
      else look(first)
    }
  }
  look(part.id)
  return [...found]
}

/** What somebody sees of a change: what has work, and what has to be there because somebody named or approved it. */
function shownOf(group, commitOf) {
  const { review } = group
  const round = review && approvalIn(review)
  const all = group.parts.map((part) => ({
    ...part,
    isMerged: isMerged(part) || isLanded(part),
    isClosed: isClosed(part),
    isLost: isLost(part),
    approval: round ? standingOf(part, commitOf(part, round, review.run)) : null
  }))
  // Somebody has to say so before a repository that was named or approved is out.
  const isNamed = ({ how, approval, repo }) => how === 'described' || (approval?.commit && !isTakenOut(group, repo))
  const parts = all.filter((part) => hasWork(part) || isNamed(part))
  // Nothing of it is left at all.
  return parts.every((part) => part.isLost) ? [] : parts
}

function finish(group, project, { commitOf, alsoFor, firstsOf }) {
  const { description, review } = group
  const { run, rounds } = review ?? { run: null, rounds: [] }
  const round = review && approvalIn(review)
  const last = rounds.at(-1)
  const ids = new Set(group.shown.map(({ id }) => id))
  let parts = group.shown.map((part) => ({
    ...part,
    /** What goes right before it, wherever that is: the ID, and the name of its repository. */
    needs: (firstsOf.get(part.id) ?? []).map(({ first, repo }) => ({ id: first, repo })),
    /** The IDs of the other parts of this change that have to be merged before this one, see `goesBefore`. */
    after: goesBefore(part, ids, firstsOf),
    /**
     * What goes before it too, although it's in another change by now, see `waitForOthers`. And what was merged of
     * that, but not into a branch where work belongs in the end.
     */
    before: [],
    mergedAside: []
  }))
  const isHere = group.places.some((part) => isAt(part, project))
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
    home: homeIn(group),
    title: group.title,
    why: description?.why ?? null,
    by: description?.by ?? null,
    parts: parts.map((part) => ({ ...part, step: steps.get(part.id) })),
    // Only what somebody said is an order. Without that, nobody knows which one goes first.
    hasOrder: parts.some(({ after }) => parts.some(({ id }) => after.includes(id))),
    isGuess: parts.length > 1 && parts.some(({ how }) => how === 'name' || how === 'since'),
    untouched: group.parts.filter((part) => !part.isAway && !parts.some(({ repo }) => repo === part.repo)).map(({ repo }) => repo),
    /** What an agent described here first, and somebody in another change since then: which one that is, and what became of it. */
    moved: [],
    run,
    /** The rounds of the review that were about this, see `reviewsOf`. */
    rounds,
    isApproved: Boolean(round),
    /** What the approval is about too: not in here anymore, see `alsoFor` above, and not even in this project. */
    alsoFor: round ? alsoFor(group.shown, round, run) : [],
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
function waitForOthers(changes, firstsOf) {
  const known = new Map(changes.flatMap((change) => change.parts.filter(({ isLost }) => !isLost).map((part) => [part.id, { change, part }])))
  for (const mine of known.values()) {
    const seen = new Set()
    const look = (at) => {
      for (const { from, first, repo } of firstsOf.get(at) ?? []) {
        if (seen.has(first)) continue
        seen.add(first)
        const other = known.get(first)
        const isInSame = mine.change === other?.change
        if (other?.part.isMerged) {
          if (!isInSame && other.part.pull?.onward) mine.part.mergedAside.push(other.part)
          // Somebody can have merged that one too soon.
          look(first)
          continue
        }
        const part = other?.part ?? from.parts.find((item) => item.id === first)
        // Its own change says it when nobody finds something.
        if (!part || isInSame || (!other && mine.change.id === from.id)) continue
        // What somebody closed doesn't come anymore, so nothing is too soon for it.
        mine.part.before.push({ repo, branch: part.branch, change: other?.change.title ?? from.description.title, pull: part.pull, isLost: isLost(part), isMissing: Boolean(other) && isOpen(part) && isMissing(part) })
      }
    }
    look(mine.part.id)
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
 * anything after that isn't covered. When that one is still somewhere, `where` says it: 'here', in the 'pull'
 * request, or on a branch of a remote.
 */
function standingOf(part, commit) {
  if (!commit) return { state: 'outside', commit: null, isPartial: false, isInPull: true }
  const { pull, pushed } = part
  // They never saw the merge itself.
  const head = part.tip ?? part.head
  // What GitHub would merge counts as much as what's here. It can also be behind, until somebody pushes.
  const isInPull = !pull || pull.head === commit.id
  const isOnItsWay = part.notInPull > 0 && !part.onlyInPull
  // After the merge, it doesn't matter what's left here of the branch.
  const isCurrent = (head === commit.id || (Boolean(part.tip) && pull?.head === commit.id)) && !part.uncommitted && (isInPull || isOnItsWay)
  const where = isCurrent || (head === commit.id && !part.uncommitted) ? 'here' : pull?.head === commit.id ? 'pull' : pushed?.head === commit.id ? `${pushed.remote}/${pushed.name}` : part.reviewedOn
  // The reviewers looked at what comes after one commit. The work can have more: on a branch that was already
  // there when the task started, or when its pull request goes into another branch by now.
  const isPartial = part.commits.some(({ id }) => id === commit.base) || part.otherCommits.includes(commit.base)
  // Without a word about that commit, nobody knows what they looked at.
  return { state: isCurrent ? 'current' : 'changed', commit: commit.id, isPartial, isUnsure: !commit.base, isInPull, where }
}

export const isUnreadable = ({ github }) => github === 'unreadable'
/** Nothing of it is on this computer, and nobody knows of a pull request. */
export const isGone = (part) => part.isAway && !part.head && !part.pull && !isUnreadable(part)
/** What became of a commit that the reviewers saw. */
const becameOf = (part, commit) => (isUnreadable(part) ? 'unknown' : isGone(part) ? 'gone' : standingOf(part, commit).state === 'current' ? 'same' : 'changed')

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
  if (!found.length && part.moreIn.length) found.push('more-here')
  if (!found.length && pull.isOld) found.push('old-answer')
  if (!found.length && part.alsoIn) found.push('also-elsewhere')
  return found
}

/** What has to be merged before this one in the same change, and isn't yet. What's in between can have been merged too soon. */
export function waitsFor(part, parts) {
  const [found, seen] = [new Set(), new Set()]
  const look = ({ after }) => {
    if (after.length) for (const other of parts) if (after.includes(other.id) && !seen.has(other)) {
      seen.add(other)
      if (other.isMerged) look(other)
      else found.add(other)
    }
  }
  look(part)
  return parts.filter((other) => found.has(other))
}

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
