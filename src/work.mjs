// Turns what Git says about a repository into pieces of work: one for each branch that changes
// something, with where it's checked out.
import { apart, hasCommits, hasMoreThan, hasSameFiles, inCommon, isBefore, isPartOf, isShared, lookAt, mergeBase, mergeBases, sentTo, sharedOn, sharedTips, sourceOf, startOf, startOfPull, tipInOriginal, tipOfMerged, tipsOf, workOn, writtenAgain } from './git.mjs'
import { gitHubRepo } from './github.mjs'
import { isSame } from './paths.mjs'
import { placeOf } from './project.mjs'
import { LONG_LIVED } from './repository.mjs'

/** A branch that nobody moved for this long, and that has no open pull request, is only counted. */
const STILL_FRESH_MS = 30 * 24 * 60 * 60_000
export const isFresh = ({ date }, now) => !date || now - date < STILL_FRESH_MS

const ORIGINAL = { kind: 'original', id: 'original', root: null, name: null }

/**
 * Looks at every folder that has a branch of this repository checked out.
 * @returns {Promise<{ repo: object, looks: { look: object, place: object }[], unreadable: { folder: string, place: object }[] }>}
 *   `unreadable` is where Git can't tell anything.
 */
export async function lookEverywhere(repo) {
  const original = await lookAt(repo.folder, repo)
  if (!original) return { repo, looks: [], unreadable: [{ folder: repo.folder, place: ORIGINAL }] }
  const others = await Promise.all(original.worktrees.map(async ({ folder }) => {
    const [look, place] = await Promise.all([lookAt(folder, repo), placeOf(folder)])
    return { look, place, folder }
  }))
  return { repo, looks: [{ look: original, place: ORIGINAL }, ...others.filter(({ look }) => look)], unreadable: others.filter(({ look }) => !look) }
}

/** The repositories on GitHub that a pull request for this one can be in, or come from. */
export const slugsOf = ({ looks }) => {
  const [first] = looks
  if (!first) return []
  const { remotes, remote } = first.look
  const sorted = [...remotes].sort((a, b) => Number(b.name === remote) - Number(a.name === remote))
  return [...new Set(sorted.map(({ url }) => gitHubRepo(url)).filter(Boolean))].slice(0, 3)
}

/** The most branches of one repository to ask GitHub about. */
const MOST_BRANCHES = 20

export const isOpen = ({ state }) => state === 'open' || state === 'draft'

/** Whether a pull request goes into a branch where work belongs in the end, and not into the one of another pull request. */
export const isAtGoal = (look, { into, isIntoMain }) => isIntoMain || isShared(look, into)
/**
 * A release can come from a branch with a name like this. Many pull requests go into it, and it goes into the main one
 * again and again, or never. The name doesn't prove that, so it's only a reason not to call anything late.
 */
const LIKE_A_VERSION = /^(releases?[/-]v?\d[\w.-]*|v\d+(\.(\d+|x))*|\d+(\.(\d+|x))+)$/i

/**
 * The branches of a repository that can have a pull request, by the name that they have on GitHub, and
 * the commit that each one was pushed with. That one changes with every push.
 */
export async function branchesToAsk({ looks }, wanted, now = Date.now()) {
  if (!looks.length) return []
  const { look: first } = looks[0]
  const { mainBranch } = first
  const fresh = looks.flatMap(({ look, place }) => look.branches
    .filter((branch) => branch.name !== mainBranch && (branch.name === look.branch || isFresh(branch, now)))
    .map((branch) => ({ look, branch, place })))
  fresh.sort((a, b) => (b.branch.date ?? 0) - (a.branch.date ?? 0))
  const found = new Map([...wanted].flatMap(([name, { goesTo }]) => [name, goesTo]).filter(Boolean).map((name) => [name, null]))
  // After a fetch, GitHub has something new to say about everything that goes into this one.
  if (mainBranch) found.set(mainBranch, (await tipsOf(first, [mainBranch])).join(' '))
  for (const { look, branch, place } of fresh.slice(0, MOST_BRANCHES)) {
    const about = wanted.get(branch.name)
    const { name, head, goal, gone } = await sourceOf(look, branch, isLooseOn(look, branch.name, place, about), { near: describedAt(look, about) })
    // It can have had a pull request under its own name before, or from where it goes, or went.
    for (const other of [branch.name, goal?.name, gone?.name]) if (other && !found.has(other)) found.set(other, null)
    found.set(name, [found.get(name), head].filter(Boolean).join(' '))
  }
  return [...found].map(([name, head]) => ({ name, head })).sort((a, b) => (a.name < b.name ? -1 : 1))
}

/**
 * Every piece of work in one repository.
 * @param {{ pulls?: object[], wanted?: Map<string, { since: number, commits: { id: string, base: string | null, isEarlier?: boolean }[], isTask: boolean, isLeft?: boolean, goesTo?: string | null }>, spans?: object[], now?: number }} context
 *   `pulls` are the pull requests of this repository, with the names that their repositories have here. The ones with
 *   `isFurther` only say what became of others, see `onwardFrom`.
 *   `wanted` are the branches that somebody named, so they have to be there even without changes, see `named` in a
 *   session. With `isTask`, it's the one of a task folder, which can be gone. On GitHub it has the name in `goesTo`, when
 *   there's one. `spans` is what single tasks did on a branch that they share with other work, see `spansOf`.
 */
export async function piecesOf({ repo, looks }, { pulls: every = [], wanted: named = new Map(), spans = [], now = Date.now() } = {}) {
  if (!looks.length) return { pieces: [], older: [] }
  const slug = slugsOf({ looks })[0] ?? null
  const older = []
  const tasks = spans.filter((span) => looks.some(({ look }) => isSame(span.folder, look.folder)))
  const asked = every.filter(({ isFurther }) => !isFurther)
  const reviewed = new Set([...named.values()].flatMap(({ commits }) => commits.map(({ id }) => id)))
  // About a commit that isn't here, Git has nothing to say.
  const isHere = await hasCommits(looks[0].look.folder, [
    ...every.flatMap(({ head, baseHead, mergedAs, commits }) => [head, baseHead, mergedAs, ...(commits ?? [])]),
    ...[...named.values()].flatMap(({ commits }) => commits.map(({ id }) => id)),
    ...tasks.flatMap(({ base, until }) => [base, until])
  ])
  const pulls = await Promise.all(asked.map(async (pull) => ({
    ...pull,
    // From another remote and by somebody else, it only has the same name, unless somebody reviewed it here.
    isOurs: pull.isOwn || pull.fromRemotes.includes(looks[0].look.remote) || [pull.head, ...(pull.commits ?? [])].some((id) => reviewed.has(id)),
    isHere: isHere(pull.head),
    baseHead: isHere(pull.baseHead) ? pull.baseHead : null,
    mergedAs: isHere(pull.mergedAs) ? pull.mergedAs : null,
    /** The newest commit of it that this computer has. Somebody can have added more on GitHub. */
    newestHere: isHere(pull.head) ? pull.head : (pull.commits?.findLast(isHere) ?? null),
    onward: await onwardFrom(looks[0].look, pull, every, isHere)
  })))
  const wanted = new Map([...named].map(([name, about]) => [name, { ...about, ids: about.commits.map(({ id }) => id), commits: about.commits.filter(({ id, isEarlier }) => !isEarlier && isHere(id)) }]))
  /** The branches here without a pull request, see `moreFor`. */
  const free = []
  const found = await Promise.all(looks.flatMap(({ look, place }) => branchesIn(look).map(async ({ isCheckedOut, ...branch }) => {
    const { name } = branch
    const isLoose = isLooseOn(look, name, place, wanted.get(name))
    const isOld = !isCheckedOut && !isLoose && !isFresh(branch, now) && !wanted.has(name)
    const said = describedAt(look, wanted.get(name))
    const source = name ? await sourceOf(look, branch, isLoose, { near: said }) : null
    const pushed = source?.head ? source : null
    const sent = isLoose || isOld ? null : await sentTo(look, name)
    const pull = isLoose ? null : await pullOf(look, branch, source, isOld ? pulls.filter(isOpen) : pulls, [sent, ...said].filter(Boolean))
    const goal = source?.goal ?? source
    // Until somebody pushes it, it can belong to the one that it follows, or where it was when somebody described it. But a
    // lot of work starts from a shared one.
    const follows = branch.upstream && (isLoose || !isShared(look, branch.upstream.name)) ? [branch.upstream] : []
    if (name && branch.head && !pull) free.push({ name, head: branch.head, hasFiles: isCheckedOut && look.files.length > 0, places: [sent, ...(pushed ? [pushed] : [...follows, ...said])].filter(Boolean) })
    if (isOld && !pull) {
      older.push({ repo: repo.name, branch: name, date: branch.date })
      return []
    }
    // After the merge, what counts is what the pull request had. Here, it can still be as it was before that, or written
    // again, or have what's new on main.
    const left = pull && !isOpen(pull) && pull.isHere && branch.head !== pull.head && !(isCheckedOut && look.files.length) ? await leftOf(look, pull, branch) : null
    const isLeft = left !== null
    const all = await piece(repo, look, isLeft ? { ...branch, head: pull.head } : branch, { place: isCheckedOut ? place : null, slug, isCheckedOut, isLoose, pushed, pull, otherPulls: alsoOpen(pull, pulls), pushesTo: pull && !isWhereItGoes(pull, goal) ? { remote: goal.remote, name: goal.name } : null })
    if (isLeft) Object.assign(all, { tip: branch.head, hasLess: left === 'less' })
    if (place.kind === 'task' && wanted.has(name)) all.startedAt = await newSince(look, all, wanted.get(name))
    const ids = wanted.get(name)?.ids ?? []
    for (const id of ids) if (await look.wasAt(name, id)) all.had.push(id)
    // Somebody can have got it from its pull request again. Then Git doesn't remember what it was like before that.
    const start = all.pull && ids.length ? await look.madeFrom(name) : null
    if (start && (await isInPull(look, all.pull, start.id, () => true))) all.had.push(...(await hadBefore(look, all.pull, ids, pulls, isHere)))
    if (isLoose) return takeApart(all, look, tasks.filter((task) => task.branch === name), isHere)
    return isCheckedOut || wanted.has(name) ? withEnd(look, all) : all
  })))
  const pieces = found.flat()
  const gone = await awayFrom(looks[0].look, { pieces, older, pulls, wanted, isHere })
  const shared = gone.length ? await sharedIn(looks[0].look) : []
  const away = await Promise.all(gone.map((branch) => pieceAway(repo, looks[0].look, branch, slug, shared)))
  const isAllIn = (item, others) => item.commits.every(({ id }) => others.some((other) => hasCommit(other, id)))
  const [branches, ended] = [pieces.filter(({ isLoose }) => !isLoose), away.filter(({ isOver }) => isOver)]
  const kept = pieces.filter((item) => {
    if (item.task || item.problem) return true
    if (!item.isLoose) return item.place || !item.isEmpty || item.pull || wanted.has(item.branch)
    // Other work ended here, and that's where it shows. Or somebody made a branch out of this, and it's still there too.
    if (item.commits.length && !item.uncommitted && isAllIn(item, ended)) return false
    return item.place || !isAllIn(item, branches)
  })
  const all = [...kept, ...away]
  await Promise.all(all.filter(({ pull }) => pull && isOpen(pull)).map(async (item) => { item.moreIn = await moreFor(looks[0].look, item.pull, free) }))
  // Git doesn't answer in the same order every time, and nobody should take that for news.
  return { pieces: all, older: older.sort((a, b) => (a.branch < b.branch ? -1 : 1)) }
}

/**
 * The branches here that have something that isn't in an open pull request, and that can belong to it. Nobody knows: most
 * of them follow the branch that it comes from, and that can also be only where they started. A commit that somebody
 * wrote again counts too. It can have the same changes, but then the pull request isn't what somebody has here.
 * @param {{ name: string, head: string, hasFiles: boolean, places: { remote: string, name: string }[] }[]} others The ones
 *   without a pull request: whether there are files without a commit, and where they are on a remote or could go.
 */
async function moreFor(look, pull, others) {
  if (!pull.isHere) return []
  const { folder } = look
  // What's in a shared one isn't anybody's own.
  const hasOwn = async ({ name, head }) => !(await isBefore(folder, head, pull.head)) && (await startOf(folder, head, await sharedTips(look, name))) !== head
  const near = others.filter(({ places }) => places.some((place) => isWhereItGoes(pull, place)))
  const answers = await Promise.all(near.map((other) => other.hasFiles || hasOwn(other)))
  return near.filter((_, index) => answers[index]).map(({ name }) => name).sort()
}

/** Where a branch was on GitHub when somebody described it, if that has another name. */
const describedAt = (look, about) => (about?.goesTo ? [{ remote: look.remote, name: about.goesTo }] : [])

/** The branches that a folder answers for, and which one is checked out there. */
function branchesIn({ branch, head, isBare, branches }) {
  const all = branches.map((item) => ({ ...item, isCheckedOut: !isBare && item.name === branch }))
  // It isn't on one, or the one that it's on has no commits yet.
  return isBare || all.some(({ isCheckedOut }) => isCheckedOut) ? all : [...all, { name: branch, head, date: null, upstream: null, isCheckedOut: true }]
}

/**
 * When somebody started something new on a branch, after somebody else named one like that. Null when it isn't new, or
 * when nobody knows. It isn't when they made the branch out of work that was there: a pull request, or commits that no
 * shared branch has.
 */
async function newSince(look, { branch, pull }, { since }) {
  const start = await look.madeFrom(branch)
  if (!start || start.at <= since || pull?.createdAt <= start.at) return null
  const left = await Promise.all((await sharedTips(look, branch)).map((tip) => mergeBase(look.folder, start.id, tip)))
  return left.includes(start.id) ? start.at : null
}

/** Whether a commit is part of some work. When that isn't here, all that anybody knows can be where it ends. */
export const hasCommit = ({ isAway, head, commits, otherCommits }, id) => (isAway && head === id) || commits.some((commit) => commit.id === id) || otherCommits.includes(id)

/** The same when it only had it before: after somebody wrote a commit again, it's still the same work. */
export const hadCommit = (piece, id) => hasCommit(piece, id) || piece.had.includes(id) || piece.pull?.head === id || Boolean(piece.pull?.commits?.includes(id))

/** Whether a pull request has a commit, as far as anybody can tell. What was in the other branch already isn't part of it. */
async function isInPull(look, pull, id, isHere) {
  if (pull.head === id || pull.commits?.includes(id)) return true
  if (pull.commits || !pull.isHere || !isHere(id) || !(await isBefore(look.folder, id, pull.head))) return false
  const start = await startOfPull(look, pull.head, pull)
  return !start || !(await isBefore(look.folder, id, start.base))
}

/** What people call a shared branch where some work was pushed. Another remote or another name has to be said. */
const nameThere = (look, name, pushed) => (pushed && (pushed.remote !== look.remote || pushed.name !== name) ? `${pushed.remote}/${pushed.name}` : name)

/** What isn't on a branch here: an open pull request, a branch that somebody named, or what somebody reviewed. */
async function awayFrom(look, { pieces, older, pulls: all, wanted, isHere: isCommitHere }) {
  const names = new Set([...pieces.flatMap(({ branch, pull }) => [branch, pull && isOpen(pull) ? pull.branch : null]), ...older.map(({ branch }) => branch)])
  const isAway = (name) => !names.has(name) && !isLooseOn(look, name, null, wanted.get(name))
  const pulls = all.filter(({ isOurs }) => isOurs)
  // One that ended can still be checked out, also under another name.
  const isHere = (pull) => pull !== null && pieces.some((piece) => piece.pull === pull)
  const missing = [...new Set([...pulls.filter(isOpen).map(({ branch }) => branch), ...wanted.keys()])].filter(isAway)
  const best = await Promise.all(missing.map(async (name) => {
    const item = lastOf(await bestOf(look, name, pulls, wanted.get(name), isCommitHere), pulls)
    return { ...item, had: await hadBefore(look, item.pull, item.about?.ids ?? [], pulls, isCommitHere) }
  }))
  // One that somebody named can have another name on GitHub. It's only there once, as what people here know it by.
  const isNamed = new Set(best.filter(({ about, pull }) => about && pull).map(({ pull }) => pull))
  const away = best.filter(({ about, pull }) => !isHere(pull) && (about || !isNamed.has(pull)))
  // What the person has open can have the name of other work here, and work also goes from one shared branch into another.
  const isKnown = new Set([...pieces, ...away].flatMap(({ pull, otherPulls }) => [pull, ...otherPulls]))
  const aside = new Set(pulls.filter((pull) => isOpen(pull) && !isKnown.has(pull) && (pull.isOwn || isLooseOn(look, pull.branch))))
  // The branch from a review can be something else by now. What the review was about is still in its pull request then.
  for (const [name, { ids, goesTo }] of wanted) for (const id of ids) {
    const has = async (some) => (await Promise.all(some.map((pull) => isInPull(look, pull, id, isCommitHere)))).includes(true)
    if (pieces.some((piece) => hadCommit(piece, id)) || away.some(({ had }) => had.includes(id)) || (await has([...away.map(({ pull }) => pull), ...aside].filter(Boolean)))) continue
    const { pull } = await bestOf(look, name, pulls.filter((other) => other.state !== 'closed' && !isKnown.has(other)), { ids: [id], goesTo }, isCommitHere)
    if (pull && (await has([pull]))) aside.add(pull)
  }
  const left = await Promise.all(away.map(({ name, pull, about }) => (pull || !about || about.isLeft ? null : leftOn(look, name, about, { pieces, pulls: all, isHere: isCommitHere }))))
  return [...away.map((item, index) => ({ ...item, left: left[index] })), ...[...aside].map((pull) => ({ name: pull.branch, pull, otherPulls: [], isAside: true }))]
}

/**
 * What's still on a remote of a branch that's gone here and has no pull request. On the usual one its name is enough,
 * and on another one somebody else's can have the same. Null when it isn't there, or not only there: everybody has it
 * already, or it has another name here.
 * @returns {Promise<{ pushed: object, head: string, base: string, starts: string[], isSure: boolean } | null>} As in
 *   `startOfPull`, and where it is.
 */
async function leftOn(look, name, { goesTo, ids }, { pieces, pulls, isHere }) {
  const { folder } = look
  const called = goesTo ?? name
  if (isShared(look, called)) return null
  const remotes = look.remotes.map((remote) => remote.name).sort((a, b) => Number(b === look.remote) - Number(a === look.remote))
  for (const remote of remotes) {
    const ref = `refs/remotes/${remote}/${called}`
    // After a while, there are many that are gone everywhere.
    const head = await look.tipOf(ref)
    const base = head && (await startOf(folder, head, await sharedTips(look, called)))
    if (!base || base === head) continue
    const isIts = remote === look.remote || (await look.wasPushed(ref)) || (await Promise.all(ids.map(async (id) => isHere(id) && isBefore(folder, id, head)))).includes(true)
    // What's left there of an earlier pull request says nothing about this one.
    const isOver = (await Promise.all(pulls.filter(({ branch }) => branch === called).map((pull) => isInPull(look, pull, head, isHere)))).includes(true)
    const isRenamed = (await Promise.all(pieces.map(async (piece) => piece.head === head || (piece.pushed?.remote === remote && piece.pushed.name === called) || (piece.branch && look.wasCalled(piece.branch, name))))).includes(true)
    if (isIts && !isOver && !isRenamed) return { pushed: { remote, name: called, head, trust: 'usual' }, head, base, starts: [base], isSure: true }
  }
  return null
}

/** The pull requests from the branch that this one goes into, the ones that ended first. */
const pullsFrom = ({ repo, into }, all) => all.filter((other) => other.branch === into && other.from === repo).sort((a, b) => (a.endedAt ?? Infinity) - (b.endedAt ?? Infinity) || 0)

/** The ones that can have taken along what this one brought into their branch. */
export const takersOf = (pull, all) => pullsFrom(pull, all).filter(({ state, endedAt }) => state === 'merged' && endedAt >= pull.endedAt)

/**
 * A pull request can go into the branch of another one. Then its work isn't where everybody gets it before that one is
 * merged too, and this follows it to there.
 * @param {object[]} all Every pull request that anybody knows about.
 * @returns {Promise<{ name: string, goal: string, pull: object | null, state: 'open' | 'over' | 'unknown' } | null>} Null
 *   when it goes right to where it belongs, or got there already. `name` is the branch where the work goes or is now,
 *   and `pull` the one from there. It's `over` when that one ended without this work.
 */
async function onwardFrom(look, pull, all, isHere) {
  if (pull.state === 'closed' || isAtGoal(look, pull)) return null
  const isIn = async (id, head) => isHere(id) && isBefore(look.folder, id, head)
  const about = ({ into }, state, next = null) => ({ name: into, goal: look.mainBranch ?? 'the main branch', pull: next, state })
  const goesOn = (at, isOver) => {
    const open = pullsFrom(at, all).find(isOpen)
    const over = LIKE_A_VERSION.test(at.into) ? null : pullsFrom(at, all).findLast(isOver)
    return about(at, open ? 'open' : over ? 'over' : 'unknown', open ?? over)
  }
  // Some teams collect work in a branch and merge that again and again. It's only over for what was there already.
  if (isOpen(pull)) return goesOn(pull, ({ endedAt }) => endedAt >= pull.createdAt)
  // From somebody's own copy, it can also have gone right into the original.
  for (const tip of await sharedOn(look, [...pull.toRemotes, 'upstream'])) for (const id of [pull.head, pull.mergedAs]) if (await isIn(id, tip)) return null
  const seen = new Set()
  for (let at = pull; ;) {
    seen.add(at)
    const later = takersOf(at, all)
    let next = null
    // The name alone says nothing: somebody can have written that branch again, or made a new one.
    for (const other of later) if (!next && !seen.has(other) && (other.commits?.includes(at.mergedAs) || (isHere(other.head) && (await isIn(at.mergedAs, other.head))))) next = other
    if (!next) return later.length ? about(at, 'unknown') : goesOn(at, () => true)
    if (isAtGoal(look, next)) return null
    at = next
  }
}

/** Whether two pull requests come from the same branch. When somebody deleted the copy of one, nobody can tell. */
const isFromSame = (one, other) => Boolean(one.from) && one.from === other.from && one.branch === other.branch

/** The commits from a review that were in another pull request from the same branch. So they were on that before. */
async function hadBefore(look, pull, ids, pulls, isHere) {
  const others = pull ? pulls.filter((other) => other !== pull && isFromSame(other, pull)) : []
  const isIn = await Promise.all(ids.map(async (id) => (await Promise.all(others.map((other) => isInPull(look, other, id, isHere)))).includes(true)))
  return ids.filter((id, index) => isIn[index])
}

/** The other open ones from the same branch. It can go into several others, and each of them needs its own. */
const alsoOpen = (pull, pulls) => (pull ? pulls.filter((other) => other !== pull && isFromSame(other, pull) && isOpen(other)) : [])

const newestFirst = (a, b) => b.updatedAt - a.updatedAt

/** Somebody can go on with a branch after the end of its pull request. Then the next one says what became of it. */
function lastOf(item, pulls) {
  const { pull } = item
  if (!pull || isOpen(pull)) return item
  const later = pulls.filter((other) => isFromSame(other, pull) && (isOpen(other) || (other.state === 'merged' && other.endedAt > pull.endedAt)))
  const [next] = later.sort((a, b) => Number(isOpen(b)) - Number(isOpen(a)) || Number(b.isOwn) - Number(a.isOwn) || newestFirst(a, b))
  return next ? { ...item, pull: next, otherPulls: alsoOpen(next, pulls) } : item
}

/**
 * The pull request of a branch that isn't here. Several people can use the same name, so the one with a commit from a
 * review of it is the right one, and then the person's own. An open one counts more than one that ended, and one from the
 * usual remote more than others. What ended before somebody named the branch was about something else.
 */
async function bestOf(look, name, pulls, about, isHere) {
  const same = await Promise.all(pulls.filter(({ branch }) => [name, about?.goesTo].includes(branch)).map(async (pull) => {
    const isReviewed = (await Promise.all((about?.ids ?? []).map((id) => isInPull(look, pull, id, isHere)))).includes(true)
    const isUp = isOpen(pull)
    // Somebody can close one and go on in another one.
    const reason = [isReviewed && pull.state !== 'closed', isUp && pull.isOwn, isReviewed, isUp, about && pull.endedAt >= about.since].findIndex(Boolean)
    // Another one can go on from the commit that was in the review.
    return { pull, reason, rest: [isUp, about?.ids?.includes(pull.head) ?? false, pull.isOwn, pull.fromRemotes.includes(look.remote)].map(Number) }
  }))
  const compare = (a, b) => a.reason - b.reason || a.rest.map((value, index) => b.rest[index] - value).find(Boolean) || newestFirst(a.pull, b.pull)
  const [best] = same.filter(({ reason }) => reason >= 0).sort(compare)
  return { name, pull: best?.pull ?? null, otherPulls: alsoOpen(best?.pull, pulls), about }
}

/** The shared branches that are here, each with every commit that it ends in: here, on its remote, and in the original of somebody's own copy. */
async function sharedIn(look) {
  const all = await Promise.all([...new Set([look.mainBranch, ...LONG_LIVED])].filter(Boolean).map(async (name) => {
    const pushed = await sourceOf(look, look.branches.find((branch) => branch.name === name) ?? { name, head: null }, true, { isForPull: true })
    return { name, pushed: pushed.head ? pushed : null, tips: [...new Set([pushed.head, await look.tipOf(`refs/heads/${name}`), await tipInOriginal(look, name)])].filter(Boolean) }
  }))
  return all.filter(({ tips }) => tips.length)
}

/** What's left of a branch that was deleted here, or that never was here. Its commits can still be. */
async function pieceAway(repo, look, { name, pull, otherPulls, had = [], about: wanted, left = null, isAside = false }, slug, shared) {
  const end = pull || !wanted ? null : await endOf(look, name, wanted, shared)
  const known = end ?? left
  const head = known?.head ?? (pull?.isHere ? pull.head : null)
  const start = known ?? (head && (await startOfPull(look, head, pull)))
  const work = start ? await workOn(look, { base: start.base, starts: start.starts, head, isCheckedOut: false }) : null
  const about = describePiece({ repo, look, branch: { name, head: head ?? pull?.head ?? null }, place: null, slug, isCheckedOut: false, pushed: known?.pushed ?? null, pull, otherPulls })
  return {
    ...(isAside ? { ...separate(about, `${pull.repo}#${pull.number}`), isAside } : about),
    // When none of it is here, GitHub can still say which commits there are.
    otherCommits: pull?.commits ?? [],
    ...work,
    ...(end && { into: nameThere(look, end.into, end.pushed), isOver: true, tip: end.tip }),
    had,
    isAway: true,
    isIntoHere: head ? Boolean(start?.isSure) : !pull || Boolean(pull.commits),
    isMixed: start?.starts.length > 1,
    isEmpty: !work?.commits.length && !work?.files.length,
    changedAt: work?.commits[0]?.date ?? pull?.updatedAt ?? null
  }
}

/**
 * Where a branch went that's gone and has no pull request: the first of the shared ones that has a commit from a
 * review of it, or where Git wrote down that somebody merged it. Only Git's word makes it sure what came along. Null
 * when nobody can tell.
 * @returns {Promise<{ into: string, pushed: object | null, head: string, tip: string | null, base: string, starts: string[], isSure: boolean } | null>}
 *   With a merge, `head` is that one, and `tip` the newest commit of the branch. The rest is as in `startOfPull`.
 */
async function endOf(look, name, { since, commits }, shared) {
  const { folder } = look
  for (const { name: into, pushed, tips } of shared) {
    if (into === name) continue
    const isThere = async (id) => (await Promise.all(tips.map((tip) => isBefore(folder, id, tip)))).includes(true)
    let reviewed = null
    for (const commit of commits) if (!reviewed && commit.base && (await isThere(commit.id))) reviewed = commit
    // Somebody can use the same name again, so it has to be the merge that brought the commit from the review.
    const merges = await look.mergesInto(into, name, since)
    for (const merge of merges) {
      if (!(await isThere(merge.head))) continue
      const tip = await tipOfMerged(folder, merge)
      if (reviewed && !(tip && (await isBefore(folder, reviewed.id, tip)) && !(await isBefore(folder, reviewed.id, merge.base)))) continue
      return { base: merge.base, starts: [merge.base], isSure: merge === merges[0], head: merge.head, tip, into, pushed }
    }
    if (reviewed) return { base: reviewed.base, starts: [reviewed.base], isSure: false, head: reviewed.id, tip: null, into, pushed }
  }
  return null
}

const isWhereItGoes = ({ branch, fromRemotes }, goal) => branch === goal.name && fromRemotes.includes(goal.remote)

/**
 * The pull request of a branch: one that comes from where the branch goes, see `sourceOf`. For one that ended, that
 * isn't enough, because people use the same names again. And one from somewhere else only has the same name, unless
 * it's the person's own and has the same work, or nobody knows where the branch goes. `near` is where it was before.
 */
async function pullOf(look, { name, head }, source, pulls, near) {
  if (!source) return null
  const from = (called, isThere, remote = source.remote) => pulls
    .filter((pull) => pull.branch === called && pull.fromRemotes.includes(remote) === isThere)
    .sort((a, b) => Number(isOpen(b)) - Number(isOpen(a)) || newestFirst(a, b))
  if (!head) return from(source.name, true).find((pull) => isOpen(pull) && (pull.isOwn || source.trust === 'set')) ?? null
  const hasSome = async () => Boolean(source.head) && (await inCommon(look, { name, head }, source.head)).hasSome
  /** Somebody can have started again. When this went there before, the next push still does. */
  const wentThere = async () => Boolean(source.head) && (await inCommon(look, { name, head }, source.head)).isFromHere
  const isIts = (pull) => isSameWork(look, pull, { name, head })
  const missingIn = async (tip) => (tip ? (await inCommon(look, { name, head }, tip)).missing : Infinity)
  const isAsGood = async (pull) => (await isIts(pull)) && (await missingIn(pull.head)) <= (await missingIn(source.head))
  const isFromThere = async (pull) => (isOpen(pull) && (pull.isOwn || source.trust === 'set' || source.isWhole || (source.trust === 'usual' && ((await hasSome()) || (await wentThere()))))) ||
    ((source.trust !== 'seen' || pull.isOwn || source.isWhole) && (await isIts(pull)))
  // The same work can be somewhere else too: one from where the branch goes counts first, and also one from its own
  // name before. But not when there's more of the branch in the place that was found.
  const { goal = source } = source
  const first = [
    ...from(goal.name, true, goal.remote).map((pull) => ({ pull, isRight: goal === source ? isFromThere : isAsGood })),
    ...(source.name === name ? [] : from(name, true)).map((pull) => ({ pull, isRight: isAsGood }))
  ].sort((a, b) => Number(isOpen(b.pull)) - Number(isOpen(a.pull)))
  const then = goal === source ? [] : from(source.name, true).map((pull) => ({ pull, isRight: isFromThere }))
  for (const { pull, isRight } of [...first, ...then]) if (await isRight(pull)) return pull
  // The branch that it followed can be gone since the merge. Then its pull request can still say that it went there.
  for (const pull of source.gone ? from(source.gone.name, true, source.gone.remote) : []) {
    if (pull.newestHere && (await inCommon(look, { name, head }, pull.newestHere)).isFromHere && (await isIts(pull))) return pull
  }
  // Somebody can have pushed it under its own name since then. It's still the same one, until there's something new in it.
  for (const place of near) for (const pull of from(place.name, true, place.remote)) if (!(await missingIn(pull.head)) && (await isAsGood(pull))) return pull
  const others = from(name, false)
  // Somebody can push it to another place by now, and that doesn't change where their pull request comes from.
  for (const pull of others) if (isOpen(pull) && pull.isOwn && (await isIts(pull))) return pull
  if (source.trust !== 'usual' || !others.length || (await hasSome())) return null
  // From somebody else, it's only the same when there's nothing here that isn't there.
  for (const pull of others) if ((await isIts(pull)) && (pull.isOwn || !(await apart(look.folder, pull.head, head))?.onlyB)) return pull
  return null
}

/** Whether a branch is the one that a pull request was made from, and not another one with its name. */
async function isSameWork(look, pull, { name, head }) {
  const { folder } = look
  if (head === pull.head) return true
  // Somebody can have changed it on GitHub before it ended, and nobody here fetched that.
  if (!pull.isHere) return !isOpen(pull) && addsNothing(look, pull, { name, head })
  const way = await apart(folder, pull.head, head)
  if (!way) return false
  if (!way.onlyB) {
    // Somebody added more, from another computer or on GitHub, where that can also be what's new on main. Or it's a new
    // branch where nobody did anything yet.
    const start = (await startOfPull(look, pull.head, pull))?.base
    return Boolean(start) && !(await isBefore(folder, head, start))
  }
  // Somebody went on, or wrote its commits again. After the end of a pull request, that's something new when there's more
  // in it than before.
  if (isOpen(pull)) return (await inCommon(look, { name, head }, pull.head)).hasSome
  if (way.onlyA) return addsNothing(look, pull, { name, head })
  // It has everything from the pull request because it went on from there. Or because it started from a shared branch,
  // after the merge.
  const starts = (await Promise.all((await sharedTips(look, name)).map((tip) => mergeBases(folder, tip, head)))).flat()
  return !(await Promise.all(starts.map((start) => start !== pull.head && isBefore(folder, pull.head, start)))).includes(true)
}

/**
 * Whether a branch has work, and all of that was in its pull request too. On top of the merge, that's only so without
 * any difference: when somebody took it back there, others can want it again. When the last commit of the pull request
 * isn't here, one from before that can say it, or what was merged.
 */
async function addsNothing(look, pull, { name, head }) {
  const { folder } = look
  const base = await startOf(folder, head, await sharedTips(look, name))
  if (!base || base === head) return false
  if (pull.mergedAs && (await isBefore(folder, pull.mergedAs, head))) return hasSameFiles(folder, base, head)
  if (pull.newestHere && !(await hasMoreThan(folder, { base, head }, pull.newestHere))) return true
  return !pull.isHere && pull.mergedAs !== null && (!(await hasMoreThan(folder, { base, head }, pull.mergedAs)) || isPartOf(folder, { from: base, to: head }, { from: `${pull.mergedAs}^`, to: pull.mergedAs }))
}

/**
 * What a branch has of its pull request, after the end of that: `all` of it, or `less`. Null when something is different
 * here, or when nobody can tell. Somebody can have taken out only the last commit, and what was before that isn't what
 * got merged.
 */
async function leftOf(look, pull, { name, head }) {
  const { folder } = look
  if (await isBefore(folder, head, pull.head)) return 'less'
  if (!(await addsNothing(look, pull, { name, head }))) return null
  const base = await startOf(folder, head, await sharedTips(look, name))
  // What starts after the merge has all of it, and nothing in it is different.
  for (const end of [pull.mergedAs, pull.head]) if (end && (await isBefore(folder, end, base))) return 'all'
  // Once everybody has all of its commits, Git can't always say anymore where it started.
  const begin = (await startOfPull(look, pull.head, pull))?.base ?? null
  const start = begin === pull.head ? null : begin
  // After a merge commit, everybody has the first commits of the pull request too, and what's here only starts after those.
  const isInside = (await isBefore(folder, base, pull.head)) && !(start && (await isBefore(folder, base, start)))
  const from = isInside ? base : start
  if (!from) return null
  const [here, there] = [{ from: base, to: head }, { from, to: pull.head }]
  if (!(await isPartOf(folder, here, there))) return null
  return (await isPartOf(folder, there, here)) ? 'all' : 'less'
}

/**
 * What's on a shared branch isn't on one of its own. In a task folder, the branch is the task's, whatever it's called.
 * For what somebody said about it, see `wanted` in `piecesOf`.
 */
const isLooseOn = (look, name, place = null, said = null) => !name || name === look.mainBranch || (isShared(look, name) && place?.kind !== 'task' && !said?.isTask)

async function piece(repo, look, branch, about) {
  const { base, starts = [base], ...more } = await beginningOf(look, branch, { repo, ...about })
  return withWork({ ...describePiece({ repo, look, branch, ...about }), ...more, isMixed: starts.length > 1 }, look, base, starts)
}

/**
 * A branch without anything new is one where nobody started, or all of it is in the main branch already,
 * without a pull request. This finds out which.
 */
async function withEnd(look, piece) {
  const { branch, head, isEmpty, isLoose, pull } = piece
  const made = isEmpty && !isLoose && !pull && head ? (await look.madeOn(branch)).at(-1)?.id : null
  return { ...piece, hasLanded: Boolean(made) && (await isBefore(look.folder, made, head)) }
}

/** Adds what changed between a commit and this piece of work. For `starts`, see `startOfPull`. */
async function withWork(about, look, base, starts = [base]) {
  const { repo, branch, head, isCheckedOut } = about
  const work = await workOn(look, { base, starts, head, isCheckedOut })
  if (!work) return { ...about, isEmpty: false, problem: `Git can't compare ${branch ?? 'the files'} in ${repo} with where it started.` }
  const files = look.files.map(({ editedAt }) => editedAt ?? 0)
  return {
    ...about,
    ...work,
    isEmpty: !work.commits.length && !work.files.length,
    changedAt: Math.max(0, work.commits[0]?.date ?? 0, ...(isCheckedOut ? files : [])) || null
  }
}

/**
 * Takes what single tasks did out of a branch that all work goes into. Each of them becomes a piece of its
 * own, also when it's pushed. Everything else there stays loose.
 * @param {object} all What's on it: the commits that aren't pushed, and the files without a commit.
 * @param {object[]} spans What each task did on this branch.
 * @param {(id: string) => boolean} isHere Whether this computer still has a commit.
 */
async function takeApart(all, look, spans, isHere) {
  const { folder } = look
  /**
   * Where some commits are now. When somebody wrote them again here, that's what counts, although the first version can
   * still be on the remote. Without anything new here, it's what's there.
   */
  const find = async (base, end) => {
    const { head, pushed } = all
    const isIn = async (tip) => (await isBefore(folder, base, end)) && isBefore(folder, end, tip)
    if (await isIn(head)) return { base, end }
    const again = await writtenAgain(folder, { base, end }, head)
    if (!pushed) return again
    const isThere = await isIn(pushed.head)
    if (again && !(await isBefore(folder, again.end, pushed.head))) return { ...again, reviewedOn: isThere ? `${pushed.remote}/${pushed.name}` : null }
    return isThere ? { base, end } : writtenAgain(folder, { base, end }, pushed.head)
  }
  const cut = (base, head, more) => withWork({ ...all, isCheckedOut: false, uncommitted: 0, conflicts: 0, busy: null, ...more, head }, look, base)
  const pieces = []
  /** Where the commits start that aren't pushed and that no task has said anything about. */
  let from = all.base === all.head ? null : all.base
  let isFree = true
  const inOrder = all.head ? [...spans].sort((a, b) => a.at - b.at) : []
  for (const [index, { task, ...span }] of inOrder.entries()) {
    // A task that still runs has everything since it started, until another one starts in the same place.
    const until = span.until ?? inOrder[index + 1]?.base ?? null
    if (!isHere(span.base) || (until && !isHere(until))) continue
    const { base, end, reviewedOn = null } = (until ? await find(span.base, until) : (await isBefore(folder, span.base, all.head)) && { base: span.base, end: all.head }) || {}
    // It's not on this branch anymore, whoever took it away.
    if (!end) continue
    const mine = until ? {} : { isCheckedOut: all.isCheckedOut, uncommitted: all.uncommitted, conflicts: all.conflicts, busy: all.busy }
    pieces.push(separate(await cut(base, end, { ...mine, task, isOver: Boolean(until), reviewedOn }), task))
    if (!until) isFree = false
    if (!from || !(await isBefore(folder, end, all.head))) continue
    if (from !== base && (await isBefore(folder, from, base))) pieces.push(separate(await cut(from, base, {}), `before ${task}`))
    if (await isBefore(folder, from, end)) from = end
  }
  if (!isFree) return pieces
  return [...pieces, from && from !== all.base ? await withWork(all, look, from) : all]
}

/** Makes something a piece of work of its own, although there can be more with the same branch. */
export const separate = (piece, apart) => ({ ...piece, id: `${piece.id}\n${apart}`, apart })

/** Something that has to be somewhere because somebody named it, but that nobody finds. */
export const lostPiece = (name, branch) => ({
  ...describePiece({ repo: { name, about: null, folder: null }, look: { folder: null, mainBranch: null, remotes: [] }, branch: { name: branch, head: null }, place: null, slug: null, isCheckedOut: false, pushed: null, pull: null, otherPulls: [] }),
  isAway: true, notPushed: null, notHere: 0, notInPull: null, onlyInPull: null
})

/** Everything about a piece of work except what it changes. */
const describePiece = ({ repo, look, branch: { name, head }, place, slug, isCheckedOut, isLoose = false, pushed, pull, otherPulls, pushesTo = null }) => ({
  id: [repo.name, name ?? '', place?.id ?? ''].join('\n'),
  /** What makes it another piece of work than the rest with this branch, see `separate`. */
  apart: null,
  repo: repo.name,
  about: repo.about,
  branch: name,
  place,
  /** Where it's checked out, which folder that was at the last look, and the folder of the original. */
  folder: look.folder,
  identity: look.identity ?? null,
  source: repo.folder,
  isCheckedOut,
  isLoose,
  /** When it started, if that was after somebody named its branch, see `newSince`. */
  startedAt: null,
  /** The task that did this on a branch that other work goes into too. */
  task: null,
  /** Nothing more comes, and what's left is where it went, without a pull request. */
  isOver: false,
  isAway: false,
  /** It only has a name in common with other work. */
  isAside: false,
  /** Where else somebody has a say in it, see `alsoIn` of a session. */
  alsoIn: null,
  /** The branches here that can have more for its pull request, see `moreFor`. */
  moreIn: [],
  /** Everything that somebody did on its branch is in the main one, without a pull request. */
  hasLanded: false,
  /** The newest commit of its branch, when `head` is what somebody merged: by hand, see `endOf`, or with its pull request. */
  tip: null,
  /** Whether the branch has less than what its pull request had, see `leftOf`. */
  hasLess: false,
  /** The commits from reviews that its branch was at before, or can have been. */
  had: [],
  /** The branch of a remote that still has what a task did, when somebody wrote that again here. */
  reviewedOn: null,
  slug,
  pull,
  otherPulls,
  /** Whether Git remembers what's on the remote. Otherwise nobody can tell what's pushed. */
  isFollowed: look.isFollowed ?? true,
  busy: isCheckedOut ? look.busy : null,
  /** Where it goes. What's on a shared branch is there already. */
  into: pull?.into ?? (isLoose ? nameThere(look, name, pushed) : look.mainBranch),
  /** Without the newest commits there, nobody can tell exactly what's new. It can be more or less than what's in here. */
  isIntoHere: true,
  /** Neither when the two were merged into each other. */
  isMixed: false,
  uncommitted: isCheckedOut ? look.files.length : 0,
  conflicts: isCheckedOut ? look.files.filter(({ isConflict }) => isConflict).length : 0,
  /** The files that were there before a task, by its ID. And everything that isn't committed, against the last commit: null when Git can't say. */
  earlier: {},
  sinceHead: null,
  // Until GitHub answers, nobody knows whether there's a pull request.
  github: slug ? 'unknown' : look.remotes.length ? 'elsewhere' : 'local',
  pushed,
  /** Where Git pushes it, when that isn't where its pull request comes from. */
  pushesTo,
  base: null,
  head,
  /** The newest ones, and the IDs of all others. */
  commits: [],
  otherCommits: [],
  /** What they change, and all files that are different. */
  inCommits: [],
  files: [],
  isEmpty: true,
  changedAt: null,
  problem: null
})

/** Where this work started, or null when there was nothing before it. And what to know about that. */
async function beginningOf(look, { name, head, upstream }, { repo, isLoose, isCheckedOut, pushed, pull }) {
  const { folder } = look
  if (!head) return { base: null }
  // What came from another shared one isn't only here either.
  if (isLoose && pushed) return { base: await startOf(folder, head, [pushed.head, await tipInOriginal(look, name), upstream && (await look.tipOf(upstream.ref))]) }
  // Without a remote, what's on a shared branch is where it belongs.
  if (isLoose && name && !look.remote) return { base: head }
  const start = pull && (await startOfPull(look, head, pull))
  if (start) return { base: start.base, starts: start.starts, isIntoHere: start.isSure }
  // Until this computer has the branch that a pull request goes into, one of the usual ones is the best guess.
  const tips = await sharedTips(look, name)
  if (tips.length) return { base: await startOf(folder, head, tips), isIntoHere: !pull }
  if (isLoose && name === look.mainBranch) {
    // There are no files where somebody could have worked on it, so it's what came with the clone.
    if (look.isBare && !isCheckedOut) return { base: head }
    return { base: head, problem: `This computer never saw ${name} of ${repo.name} on ${look.remote}, so nobody knows which commits are only here.` }
  }
  return { base: head, isIntoHere: false, problem: `Nobody here knows the main branch of ${repo.name}, so the commits on its other branches are left out.` }
}

/** How far a branch is from where it was pushed to, and from its pull request. */
export async function distances({ folder, head, pushed, pull }) {
  const [remote, github] = await Promise.all([
    pushed && head ? apart(folder, pushed.head, head) : null,
    pull?.isHere && head ? apart(folder, pull.head, head) : null
  ])
  return {
    notPushed: remote?.onlyB ?? null,
    notHere: remote?.onlyA ?? 0,
    // Null: this computer doesn't have the commit that the pull request ends in.
    notInPull: pull ? (github?.onlyB ?? null) : null,
    onlyInPull: pull ? (github?.onlyA ?? null) : null
  }
}
