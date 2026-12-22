// Turns what Git says about a repository into pieces of work: one for each branch that changes
// something, with where it's checked out.
import { apart, hasCommits, lookAt, mergeBase, pushedTo, startOf, startOfPull, tipInOriginal, tipsOf, workOn } from './git.mjs'
import { gitHubRepo } from './github.mjs'
import { isSame } from './paths.mjs'
import { placeOf } from './project.mjs'
import { LONG_LIVED } from './repository.mjs'

/** A branch that nobody moved for this long, and that has no open pull request, is only counted. */
const STILL_FRESH_MS = 30 * 24 * 60 * 60_000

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

const isOpen = ({ state }) => state === 'open' || state === 'draft'

/**
 * The branches of a repository that can have a pull request, by the name that they have on GitHub, and
 * the commit that each one was pushed with. That one changes with every push.
 */
export async function branchesToAsk({ looks }, wanted, now = Date.now()) {
  if (!looks.length) return []
  const { mainBranch } = looks[0].look
  const fresh = looks.flatMap(({ look }) => look.branches
    .filter((branch) => branch.name !== mainBranch && (branch.name === look.branch || !branch.date || now - branch.date < STILL_FRESH_MS))
    .map((branch) => ({ look, branch })))
  fresh.sort((a, b) => (b.branch.date ?? 0) - (a.branch.date ?? 0))
  const found = new Map([...wanted].filter((name) => name !== mainBranch).map((name) => [name, null]))
  for (const { look, branch } of fresh.slice(0, MOST_BRANCHES)) {
    const pushed = await pushedTo(look, branch)
    found.set(pushed?.name ?? branch.name, pushed?.head ?? null)
  }
  return [...found].map(([name, head]) => ({ name, head })).sort((a, b) => (a.name < b.name ? -1 : 1))
}

/**
 * Every piece of work in one repository.
 * @param {{ pulls?: object[], wanted?: Set<string>, spans?: object[], now?: number }} context
 *   `pulls` are the pull requests of this repository, and `wanted` the branches that somebody named, so
 *   they have to be there even without changes. `spans` is what single tasks did on a branch that they
 *   share with other work, see `spansOf`.
 */
export async function piecesOf({ repo, looks }, { pulls: asked = [], wanted = new Set(), spans = [], now = Date.now() } = {}) {
  if (!looks.length) return { pieces: [], older: [] }
  const { look } = looks[0]
  const slug = slugsOf({ looks })[0] ?? null
  const older = []
  // About a commit that isn't here, Git has nothing to say.
  const isHere = await hasCommits(look.folder, asked.flatMap(({ head, baseHead }) => [head, baseHead]))
  const pulls = asked.map((pull) => ({ ...pull, isHere: isHere(pull.head), baseHead: isHere(pull.baseHead) ? pull.baseHead : null }))
  const open = looks.filter(({ look }) => !look.isBare).map(async ({ look, place }) => {
    const branch = look.branches.find(({ name }) => name === look.branch) ?? { name: look.branch, head: look.head, date: null, upstream: null }
    const all = await withEnd(look, await piece(repo, look, branch, { place, slug, isCheckedOut: true, pulls }))
    return takeApart(all, look, spans.filter((span) => isSame(span.folder, look.folder)))
  })
  const closed = look.branches.filter(({ name }) => (look.isBare || name !== look.branch) && name !== look.mainBranch).map(async (branch) => {
    const isFresh = !branch.date || now - branch.date < STILL_FRESH_MS
    if (!isFresh && !wanted.has(branch.name) && !pulls.some((pull) => pull.branch === branch.name && isOpen(pull))) {
      older.push({ repo: repo.name, branch: branch.name, date: branch.date })
      return null
    }
    const found = await piece(repo, look, branch, { place: null, slug, isCheckedOut: false, pulls })
    return wanted.has(branch.name) ? withEnd(look, found) : found
  })
  const pieces = (await Promise.all([...open, ...closed])).flat().filter(Boolean)
  const names = new Set([look.mainBranch, ...pieces.flatMap(({ branch, pull }) => [branch, pull?.branch])])
  const away = await Promise.all(awayFrom(names, pulls, wanted, older).map((branch) => pieceAway(repo, look, branch, slug)))
  // Without a place, it's only worth showing for what it changes.
  return { pieces: [...pieces.filter((item) => item.place || !item.isEmpty || item.pull || wanted.has(item.branch)), ...away], older }
}

/** Branches that aren't on this computer: with an open pull request, or named by somebody. */
function awayFrom(isHere, pulls, wanted, older) {
  const names = new Set([...pulls.filter(isOpen).map(({ branch }) => branch), ...wanted])
  return [...names]
    .filter((name) => !isHere.has(name) && !older.some(({ branch }) => branch === name))
    .map((name) => bestOf(name, pulls))
}

/** The other open ones from the same branch. It can go into several others, and each of them needs its own. */
const alsoOpen = (pull, pulls) => (pull ? pulls.filter((other) => other !== pull && other.branch === pull.branch && isOpen(other)) : [])

/** An open one counts more than one that ended, and a newer one more than an older one. */
function bestOf(name, pulls) {
  const same = pulls.filter(({ branch }) => branch === name)
  const pull = same.find(isOpen) ?? same.sort((a, b) => b.updatedAt - a.updatedAt)[0] ?? null
  return { name, pull, otherPulls: alsoOpen(pull, pulls) }
}

/** What's left of a branch that was deleted here, or that never was here. Its commits can still be. */
async function pieceAway(repo, look, { name, pull, otherPulls }, slug) {
  const head = pull?.isHere ? pull.head : null
  const base = head && (await startOfPull(look, head, pull))
  const work = base ? await workOn(look, { base, head, isCheckedOut: false }) : null
  return {
    ...describePiece({ repo, look, branch: { name, head: pull?.head ?? null }, place: null, slug, isCheckedOut: false, pushed: null, pull, otherPulls }),
    ...work,
    isAway: true,
    isIntoHere: !head || Boolean(base),
    isEmpty: !work?.files.length,
    changedAt: work?.commits[0]?.date ?? pull?.updatedAt ?? null
  }
}

/**
 * The pull request of a branch. The name alone isn't enough for one that ended: people use the same
 * names again.
 */
async function pullOf(look, { head, name }, pushed, pulls) {
  const same = pulls.filter(({ branch }) => branch === (pushed?.name ?? name))
  const open = same.find(isOpen)
  if (open || !head) return open ?? null
  for (const pull of same.sort((a, b) => b.updatedAt - a.updatedAt)) if (await isSameWork(look, pull, head)) return pull
  return null
}

/** Whether a branch is the one that an ended pull request was made from, and not a new one with its name. */
async function isSameWork(look, pull, head) {
  const { folder } = look
  if (head === pull.head) return true
  const way = pull.isHere && (await apart(folder, pull.head, head))
  if (!way || (way.onlyA && way.onlyB)) return false
  if (way.onlyA) {
    // Somebody pushed more from another computer. Or it's a new branch where nobody did anything yet.
    const start = await startOfPull(look, pull.head, pull)
    return Boolean(start) && head !== start && (await mergeBase(folder, start, head)) === start
  }
  // It has everything from the pull request because it went on from there. Or because it started from the
  // main branch, after the merge.
  const start = await startOf(folder, head, await tipsOf(look, [look.mainBranch]))
  return !start || start === pull.head || (await mergeBase(folder, start, pull.head)) !== pull.head
}

/** Work goes into these, so what's on one of them isn't on a branch of its own. */
const isShared = (look, name) => !name || name === look.mainBranch || LONG_LIVED.includes(name)

async function piece(repo, look, branch, { place, slug, isCheckedOut, pulls }) {
  const { name } = branch
  const isLoose = isShared(look, name)
  const pushed = name ? await pushedTo(look, branch) : null
  const pull = name && name !== look.mainBranch ? await pullOf(look, branch, pushed, pulls) : null
  const { base, ...more } = await beginningOf(look, branch, { repo, isLoose, pushed, pull })
  return withWork({ ...describePiece({ repo, look, branch, place, slug, isCheckedOut, isLoose, pushed, pull, otherPulls: alsoOpen(pull, pulls) }), ...more }, look, base)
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
 * @param {object} all What's checked out: the commits that aren't pushed, and the files without a commit.
 */
async function takeApart(all, look, spans) {
  const { folder } = look
  const isBefore = async (a, b) => (await mergeBase(folder, a, b)) === a
  const cut = (base, head, more) => withWork({ ...all, isCheckedOut: false, uncommitted: 0, conflicts: 0, busy: null, ...more, head }, look, base)
  const pieces = []
  /** Where the commits start that aren't pushed and that no task has said anything about. */
  let from = all.pushed ? all.base : null
  let isFree = true
  const inOrder = [...spans].sort((a, b) => a.at - b.at)
  for (const [index, { task, branch: name, base, ...span }] of inOrder.entries()) {
    const isNow = name === all.branch
    const branch = isNow ? all : look.branches.find((item) => item.name === name)
    // A task that still runs has everything since it started, until another one starts in the same place.
    const until = span.until ?? inOrder.slice(index + 1).find((later) => later.branch === name)?.base
    const end = until ?? (isNow ? all.head : null)
    // Once somebody rewrote the branch, or went to another one in the middle, nobody can tell anymore.
    if (!isShared(look, name) || !branch?.head || !end || !(await isBefore(base, end)) || !(await isBefore(end, branch.head))) continue
    const mine = until ? {} : { isCheckedOut: true, uncommitted: all.uncommitted, conflicts: all.conflicts, busy: all.busy }
    const pushed = isNow ? all.pushed : await pushedTo(look, branch)
    pieces.push(await cut(base, end, { ...mine, id: `${all.id}\n${task}`, branch: name, isLoose: true, pull: null, pushed, task, isOver: Boolean(until) }))
    if (!until) isFree = false
    if (!isNow || !from) continue
    if (from !== base && (await isBefore(from, base))) pieces.push(await cut(from, base, { id: `${all.id}\nbefore ${task}` }))
    if (await isBefore(from, end)) from = end
  }
  if (!isFree) return pieces
  return [...pieces, from && from !== all.base ? await withWork(all, look, from) : all]
}

/** Everything about a piece of work except what it changes. */
const describePiece = ({ repo, look, branch: { name, head }, place, slug, isCheckedOut, isLoose = false, pushed, pull, otherPulls }) => ({
  id: [repo.name, name ?? '', place?.id ?? ''].join('\n'),
  repo: repo.name,
  about: repo.about,
  branch: name,
  place,
  /** Where it's checked out, and the folder of the original. */
  folder: look.folder,
  source: repo.folder,
  isCheckedOut,
  isLoose,
  /** The task that did this on a branch that other work goes into too, and whether it's over. */
  task: null,
  isOver: false,
  isAway: false,
  /** Everything that somebody did on its branch is in the main one, without a pull request. */
  hasLanded: false,
  slug,
  pull,
  otherPulls,
  busy: isCheckedOut ? look.busy : null,
  into: pull?.into ?? look.mainBranch,
  /** Without that branch, nobody can tell exactly what's new. It can be more or less than what's in here. */
  isIntoHere: true,
  uncommitted: isCheckedOut ? look.files.length : 0,
  conflicts: isCheckedOut ? look.files.filter(({ isConflict }) => isConflict).length : 0,
  /** The files that were there before a task, by its ID. */
  earlier: {},
  // Until GitHub answers, nobody knows whether there's a pull request.
  github: slug ? 'unknown' : look.remotes.length ? 'elsewhere' : 'local',
  pushed,
  base: null,
  head,
  /** The newest ones, and the IDs of all others. */
  commits: [],
  otherCommits: [],
  files: [],
  isEmpty: true,
  changedAt: null,
  problem: null
})

/** Where this work started, or null when there was nothing before it. And what to know about that. */
async function beginningOf(look, { name, head }, { repo, isLoose, pushed, pull }) {
  const { folder } = look
  if (!head) return { base: null }
  if (isLoose && name) return { base: pushed ? await startOf(folder, head, [pushed.head, await tipInOriginal(look, name)]) : head }
  const base = pull && (await startOfPull(look, head, pull))
  if (base) return { base }
  // Until this computer has the branch that a pull request goes into, one of the usual ones is the best guess.
  const tips = await tipsOf(look, [look.mainBranch, ...LONG_LIVED].filter((other) => other !== name))
  if (tips.length) return { base: await startOf(folder, head, tips), isIntoHere: !pull }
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
