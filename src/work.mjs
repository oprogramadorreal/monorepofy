// Turns what Git says about a repository into pieces of work: one for each branch that changes
// something, with where it's checked out.
import { apart, goesTo, hasCommits, lookAt, mergeBase, pushedTo, startOf, startOfPull, tipInOriginal, tipsOf, workOn, writtenAgain } from './git.mjs'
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
 * @returns {Promise<{ repo: object, looks: { look: object, place: object }[], problem: string | null }>}
 */
export async function lookEverywhere(repo) {
  const original = await lookAt(repo.folder, repo)
  if (!original) return { repo, looks: [], problem: `Git can't read ${repo.name}. Run git status in it to see why.` }
  const others = await Promise.all(original.worktrees.map(async ({ folder }) => {
    const [look, place] = await Promise.all([lookAt(folder, repo), placeOf(folder)])
    return { look, place, folder }
  }))
  const unreadable = others.filter(({ look }) => !look).map(({ folder }) => folder)
  return {
    repo,
    looks: [{ look: original, place: ORIGINAL }, ...others.filter(({ look }) => look)],
    problem: unreadable.length ? `Git can't read ${repo.name} in ${unreadable.join(', ')}.` : null
  }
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

/**
 * The branches of a repository that can have a pull request, by the name that they have on GitHub, and
 * the commit that each one was pushed with. That one changes with every push.
 */
export async function branchesToAsk({ looks }, wanted, now = Date.now()) {
  if (!looks.length) return []
  const { look: first } = looks[0]
  const { mainBranch } = first
  const fresh = looks.flatMap(({ look }) => look.branches
    .filter((branch) => branch.name !== mainBranch && (branch.name === look.branch || isFresh(branch, now)))
    .map((branch) => ({ look, branch })))
  fresh.sort((a, b) => (b.branch.date ?? 0) - (a.branch.date ?? 0))
  const found = new Map([...wanted.keys()].map((name) => [name, null]))
  // After a fetch, GitHub has something new to say about everything that goes into this one.
  if (mainBranch) found.set(mainBranch, (await tipsOf(first, [mainBranch])).join(' '))
  for (const { look, branch } of fresh.slice(0, MOST_BRANCHES)) {
    const pushed = await pushedTo(look, branch)
    found.set(pushed?.name ?? branch.name, pushed?.head ?? null)
  }
  return [...found].map(([name, head]) => ({ name, head })).sort((a, b) => (a.name < b.name ? -1 : 1))
}

/**
 * Every piece of work in one repository.
 * @param {{ pulls?: object[], wanted?: Map<string, { since: number, commits: { id: string, base: string | null }[] }>, spans?: object[], now?: number }} context
 *   `pulls` are the pull requests of this repository, with the names that their repositories have here.
 *   `wanted` are the branches that somebody named, so they have to be there even without changes. `spans` is
 *   what single tasks did on a branch that they share with other work, see `spansOf`.
 */
export async function piecesOf({ repo, looks }, { pulls: asked = [], wanted: named = new Map(), spans = [], now = Date.now() } = {}) {
  if (!looks.length) return { pieces: [], older: [] }
  const slug = slugsOf({ looks })[0] ?? null
  const older = []
  const tasks = spans.filter((span) => looks.some(({ look }) => isSame(span.folder, look.folder)))
  // About a commit that isn't here, Git has nothing to say.
  const isHere = await hasCommits(looks[0].look.folder, [
    ...asked.flatMap(({ head, baseHead }) => [head, baseHead]),
    ...[...named.values()].flatMap(({ commits }) => commits.map(({ id }) => id)),
    ...tasks.flatMap(({ base, until }) => [base, until])
  ])
  const pulls = asked.map((pull) => ({ ...pull, isHere: isHere(pull.head), baseHead: isHere(pull.baseHead) ? pull.baseHead : null }))
  const wanted = new Map([...named].map(([name, about]) => [name, { ...about, commits: about.commits.filter(({ id }) => isHere(id)) }]))
  const found = await Promise.all(looks.flatMap(({ look, place }) => branchesIn(look).map(async ({ isCheckedOut, ...branch }) => {
    const { name } = branch
    const isLoose = isShared(look, name, place)
    const pushed = name ? await pushedTo(look, branch) : null
    const pull = isLoose ? null : await pullOf(look, branch, pushed, pulls)
    if (!isCheckedOut && !isLoose && !isFresh(branch, now) && !wanted.has(name) && !(pull && isOpen(pull))) {
      older.push({ repo: repo.name, branch: name, date: branch.date })
      return []
    }
    const all = await piece(repo, look, branch, { place: isCheckedOut ? place : null, slug, isCheckedOut, isLoose, pushed, pull, otherPulls: alsoOpen(pull, pulls) })
    if (isLoose) return takeApart(all, look, tasks.filter((task) => task.branch === name), isHere)
    return isCheckedOut || wanted.has(name) ? withEnd(look, all) : all
  })))
  const pieces = found.flat()
  const gone = awayFrom(looks[0].look, { pieces, older, pulls, wanted })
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
  // Git doesn't answer in the same order every time, and nobody should take that for news.
  return { pieces: [...kept, ...away], older: older.sort((a, b) => (a.branch < b.branch ? -1 : 1)) }
}

/** The branches that a folder answers for, and which one is checked out there. */
function branchesIn({ branch, head, isBare, branches }) {
  const all = branches.map((item) => ({ ...item, isCheckedOut: !isBare && item.name === branch }))
  // It isn't on one, or the one that it's on has no commits yet.
  return isBare || all.some(({ isCheckedOut }) => isCheckedOut) ? all : [...all, { name: branch, head, date: null, upstream: null, isCheckedOut: true }]
}

/** Whether a commit is part of some work. */
export const hasCommit = ({ head, commits, otherCommits }, id) => head === id || commits.some((commit) => commit.id === id) || otherCommits.includes(id)

/** What isn't on a branch here: an open pull request, or a branch that somebody named. */
function awayFrom(look, { pieces, older, pulls: all, wanted }) {
  const names = new Set([...pieces.flatMap(({ branch, pull }) => [branch, pull?.branch]), ...older.map(({ branch }) => branch)])
  const isAway = (name) => !names.has(name) && !isShared(look, name)
  // From another remote and by somebody else, it only has the same name.
  const pulls = all.filter(({ isOwn, fromRemotes }) => isOwn || fromRemotes.includes(look.remote))
  const away = [...new Set([...pulls.filter(isOpen).map(({ branch }) => branch), ...wanted.keys()])].filter(isAway).map((name) => bestOf(look, name, pulls, wanted.get(name)))
  // What the person has open can have the name of other work here, and work also goes from one shared branch into another.
  const isKnown = new Set([...pieces, ...away].flatMap(({ pull, otherPulls }) => [pull, ...otherPulls]))
  const aside = pulls.filter((pull) => isOpen(pull) && !isKnown.has(pull) && (pull.isOwn || isShared(look, pull.branch))).map((pull) => ({ name: pull.branch, pull, otherPulls: [], isAside: true }))
  return [...away, ...aside]
}

/** The other open ones from the same branch. It can go into several others, and each of them needs its own. */
const alsoOpen = (pull, pulls) => (pull ? pulls.filter((other) => other !== pull && other.branch === pull.branch && other.from === pull.from && isOpen(other)) : [])

const newestFirst = (a, b) => b.updatedAt - a.updatedAt

/**
 * The pull request of a branch that isn't here. An open one counts more than one that ended, and one from the
 * usual remote more than others. What ended before somebody named the branch was about something else.
 */
function bestOf({ remote }, name, pulls, about) {
  const same = pulls.filter(({ branch }) => branch === name).sort((a, b) => Number(b.fromRemotes.includes(remote)) - Number(a.fromRemotes.includes(remote)))
  const pull = same.find(isOpen) ?? same.filter(({ endedAt }) => about && endedAt >= about.since).sort(newestFirst)[0] ?? null
  return { name, pull, otherPulls: alsoOpen(pull, pulls), about }
}

/** The shared branches that are here, each with every commit that it ends in: here, on its remote, and in the original of somebody's own copy. */
async function sharedIn(look) {
  const all = await Promise.all([...new Set([look.mainBranch, ...LONG_LIVED])].filter(Boolean).map(async (name) => {
    const pushed = await pushedTo(look, look.branches.find((branch) => branch.name === name) ?? { name })
    return { name, pushed, tips: [...new Set([pushed?.head, await look.tipOf(`refs/heads/${name}`), await tipInOriginal(look, name)])].filter(Boolean) }
  }))
  return all.filter(({ tips }) => tips.length)
}

/** What's left of a branch that was deleted here, or that never was here. Its commits can still be. */
async function pieceAway(repo, look, { name, pull, otherPulls, about: wanted, isAside = false }, slug, shared) {
  const end = pull || !wanted ? null : await endOf(look, name, wanted, shared)
  const head = end?.head ?? (pull?.isHere ? pull.head : null)
  const start = end ? { base: end.base, isSure: true } : head && (await startOfPull(look, head, pull))
  const work = start ? await workOn(look, { base: start.base, head, isCheckedOut: false }) : null
  const about = describePiece({ repo, look, branch: { name, head: head ?? pull?.head ?? null }, place: null, slug, isCheckedOut: false, pushed: end?.pushed ?? null, pull, otherPulls })
  return {
    ...(isAside ? { ...separate(about, `${pull.repo}#${pull.number}`), isAside } : about),
    ...work,
    ...(end && { into: end.into, isOver: true }),
    isAway: true,
    isIntoHere: !head || Boolean(start?.isSure),
    isEmpty: !work?.commits.length && !work?.files.length,
    changedAt: work?.commits[0]?.date ?? pull?.updatedAt ?? null
  }
}

/**
 * Where a branch went that's gone and has no pull request: the first of the shared ones that has a commit from a
 * review of it, or where Git wrote down that somebody merged it. Null when nobody can tell.
 */
async function endOf(look, name, { since, commits }, shared) {
  for (const { name: into, pushed, tips } of shared) {
    if (into === name) continue
    const merge = await look.mergedInto(into, name, since)
    for (const { base, head } of [...commits.map(({ id, base }) => ({ base, head: id })), merge].filter((item) => item?.base)) {
      for (const tip of tips) if ((await mergeBase(look.folder, head, tip)) === head) return { base, head, into, pushed }
    }
  }
  return null
}

/**
 * The pull request of a branch. When it comes from another remote or ended already, the name alone isn't
 * enough: people use the same names again.
 */
async function pullOf(look, branch, pushed, pulls) {
  const { remote, name } = pushed ?? goesTo(look, branch)
  const same = pulls.filter((pull) => pull.branch === name)
  const own = same.find((pull) => isOpen(pull) && pull.fromRemotes.includes(remote))
  if (own || !branch.head) return own ?? null
  for (const pull of same.sort((a, b) => Number(isOpen(b)) - Number(isOpen(a)) || newestFirst(a, b))) if (await isSameWork(look, pull, branch.head)) return pull
  return null
}

/** Whether a branch is the one that a pull request was made from, and not another one with its name. */
async function isSameWork(look, pull, head) {
  const { folder } = look
  if (head === pull.head) return true
  const way = pull.isHere && (await apart(folder, pull.head, head))
  if (!way || (way.onlyA && way.onlyB)) return false
  if (way.onlyA) {
    // Somebody pushed more from another computer. Or it's a new branch where nobody did anything yet.
    const start = (await startOfPull(look, pull.head, pull))?.base
    return Boolean(start) && head !== start && (await mergeBase(folder, start, head)) === start
  }
  // It has everything from the pull request because it went on from there. Or because it started from the
  // main branch, after the merge.
  const start = await startOf(folder, head, await tipsOf(look, [look.mainBranch]))
  return !start || start === pull.head || (await mergeBase(folder, start, pull.head)) !== pull.head
}

/** Work goes into these, so what's on one of them isn't on a branch of its own. In a task folder, the branch is the task's. */
const isShared = (look, name, place = null) => !name || name === look.mainBranch || (LONG_LIVED.includes(name) && place?.kind !== 'task')

async function piece(repo, look, branch, about) {
  const { base, ...more } = await beginningOf(look, branch, { repo, ...about })
  return withWork({ ...describePiece({ repo, look, branch, ...about }), ...more }, look, base)
}

/**
 * A branch without anything new is one where nobody started, or all of it is in the main branch already,
 * without a pull request. This finds out which.
 */
async function withEnd(look, piece) {
  const { branch, head, isEmpty, isLoose, pull } = piece
  const made = isEmpty && !isLoose && !pull && head ? await look.madeOn(branch) : null
  return { ...piece, hasLanded: Boolean(made) && (await mergeBase(look.folder, made, head)) === made }
}

/** Adds what changed between a commit and this piece of work. */
async function withWork(about, look, base) {
  const { repo, branch, head, isCheckedOut } = about
  const work = await workOn(look, { base, head, isCheckedOut })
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
  const isBefore = async (a, b) => (await mergeBase(folder, a, b)) === a
  /** Where some commits are now. They can be on the remote only, and somebody can have written them again. */
  const find = async (base, end) => {
    const tips = [...new Set([all.head, all.pushed?.head])].filter(Boolean)
    if (await isBefore(base, end)) for (const tip of tips) if (await isBefore(end, tip)) return { base, end }
    for (const tip of tips) {
      const again = await writtenAgain(folder, { base, end }, tip)
      if (again) return again
    }
    return null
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
    const { base, end } = (until ? await find(span.base, until) : (await isBefore(span.base, all.head)) && { base: span.base, end: all.head }) || {}
    // It's not on this branch anymore, whoever took it away.
    if (!end) continue
    const mine = until ? {} : { isCheckedOut: all.isCheckedOut, uncommitted: all.uncommitted, conflicts: all.conflicts, busy: all.busy }
    pieces.push(separate(await cut(base, end, { ...mine, task, isOver: Boolean(until) }), task))
    if (!until) isFree = false
    if (!from || !(await isBefore(end, all.head))) continue
    if (from !== base && (await isBefore(from, base))) pieces.push(separate(await cut(from, base, {}), `before ${task}`))
    if (await isBefore(from, end)) from = end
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
const describePiece = ({ repo, look, branch: { name, head }, place, slug, isCheckedOut, isLoose = false, pushed, pull, otherPulls }) => ({
  id: [repo.name, name ?? '', place?.id ?? ''].join('\n'),
  /** What makes it another piece of work than the rest with this branch, see `separate`. */
  apart: null,
  repo: repo.name,
  about: repo.about,
  branch: name,
  place,
  /** Where it's checked out, and the folder of the original. */
  folder: look.folder,
  source: repo.folder,
  isCheckedOut,
  isLoose,
  /** The task that did this on a branch that other work goes into too. */
  task: null,
  /** Nothing more comes, and what's left is where it went, without a pull request. */
  isOver: false,
  isAway: false,
  /** It only has a name in common with other work. */
  isAside: false,
  /** Everything that somebody did on its branch is in the main one, without a pull request. */
  hasLanded: false,
  slug,
  pull,
  otherPulls,
  /** Whether Git remembers what's on the remote. Otherwise nobody can tell what's pushed. */
  isFollowed: look.isFollowed ?? true,
  busy: isCheckedOut ? look.busy : null,
  into: pull?.into ?? look.mainBranch,
  /** Without the newest commits there, nobody can tell exactly what's new. It can be more or less than what's in here. */
  isIntoHere: true,
  uncommitted: isCheckedOut ? look.files.length : 0,
  conflicts: isCheckedOut ? look.files.filter(({ isConflict }) => isConflict).length : 0,
  /** The files that were there before a task, by its ID. And everything that isn't committed, against the last commit. */
  earlier: {},
  sinceHead: null,
  // Until GitHub answers, nobody knows whether there's a pull request.
  github: slug ? 'unknown' : look.remotes.length ? 'elsewhere' : 'local',
  pushed,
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
async function beginningOf(look, { name, head }, { repo, isLoose, isCheckedOut, pushed, pull }) {
  const { folder } = look
  if (!head) return { base: null }
  if (isLoose && pushed) return { base: await startOf(folder, head, [pushed.head, await tipInOriginal(look, name)]) }
  // Without a remote, what's on a shared branch is where it belongs.
  if (isLoose && name && !look.remote) return { base: head }
  const start = pull && (await startOfPull(look, head, pull))
  if (start) return { base: start.base, isIntoHere: start.isSure }
  // Until this computer has the branch that a pull request goes into, one of the usual ones is the best guess.
  const tips = await tipsOf(look, [look.mainBranch, ...LONG_LIVED].filter((other) => other !== name))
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
