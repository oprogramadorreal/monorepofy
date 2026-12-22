// Turns what Git says about a repository into pieces of work: one for each branch that changes
// something, with where it's checked out.
import { apart, hasCommit, lookAt, mergeBase, pushedTo, startOf, tipOf, workOn } from './git.mjs'
import { gitHubRepo } from './github.mjs'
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
  const found = new Map([...wanted].map((name) => [name, null]))
  for (const { look, branch } of fresh.slice(0, MOST_BRANCHES)) {
    const pushed = await pushedTo(look, branch)
    found.set(pushed?.name ?? branch.name, pushed?.head ?? null)
  }
  return [...found].map(([name, head]) => ({ name, head })).sort((a, b) => (a.name < b.name ? -1 : 1))
}

/**
 * Every piece of work in one repository.
 * @param {{ pulls?: object[], wanted?: Set<string>, now?: number }} context
 *   `pulls` are the pull requests of this repository, and `wanted` the branches that somebody named, so
 *   they have to be there even without changes.
 */
export async function piecesOf({ repo, looks }, { pulls = [], wanted = new Set(), now = Date.now() } = {}) {
  if (!looks.length) return { pieces: [], older: [] }
  const slug = slugsOf({ looks })[0] ?? null
  const older = []
  const open = looks.map(({ look, place }) => {
    const branch = look.branches.find(({ name }) => name === look.branch) ?? { name: look.branch, head: look.head, date: null, upstream: null }
    return piece(repo, look, branch, { place, slug, isCheckedOut: true, pulls })
  })
  const { look } = looks[0]
  const closed = look.branches.filter(({ name }) => name !== look.branch && name !== look.mainBranch).map(async (branch) => {
    const isFresh = !branch.date || now - branch.date < STILL_FRESH_MS
    if (!isFresh && !wanted.has(branch.name) && !pulls.some((pull) => pull.branch === branch.name && isOpen(pull))) {
      older.push({ repo: repo.name, branch: branch.name, date: branch.date })
      return null
    }
    return piece(repo, look, branch, { place: null, slug, isCheckedOut: false, pulls })
  })
  const pieces = (await Promise.all([...open, ...closed])).filter(Boolean)
  const isHere = new Set(pieces.flatMap(({ branch, pull }) => [branch, pull?.branch]))
  const away = await Promise.all(awayFrom(isHere, pulls, wanted, older).map(({ name, pull }) => pieceAway(repo, look, name, pull, slug)))
  // Without a place, it's only worth showing for what it changes.
  return { pieces: [...pieces.filter((item) => item.place || !item.isEmpty || item.pull || wanted.has(item.branch)), ...away], older }
}

/** Branches that aren't on this computer: with an open pull request, or named by somebody. */
function awayFrom(isHere, pulls, wanted, older) {
  const names = new Set([...pulls.filter(isOpen).map(({ branch }) => branch), ...wanted])
  return [...names]
    .filter((name) => !isHere.has(name) && !older.some(({ branch }) => branch === name))
    .map((name) => ({ name, pull: bestOf(pulls.filter(({ branch }) => branch === name)) }))
}

/** An open one counts more than one that ended, and a newer one more than an older one. */
const bestOf = (pulls) => pulls.find(isOpen) ?? [...pulls].sort((a, b) => b.updatedAt - a.updatedAt)[0] ?? null

/** What's left of a branch that was deleted here, or that never was here. Its commits can still be. */
async function pieceAway(repo, look, name, pull, slug) {
  const head = pull && (await hasCommit(look.folder, pull.head)) ? pull.head : null
  const base = head && (await mergeBase(look.folder, pull.baseHead, head))
  const work = base ? await workOn(look, { base, head, isCheckedOut: false }) : null
  return {
    ...describePiece({ repo, look, branch: { name, head: pull?.head ?? null }, place: null, slug, isCheckedOut: false, pushed: null, pull }),
    ...work,
    isAway: true,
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
  const way = await apart(folder, pull.head, head)
  if (!way || (way.onlyA && way.onlyB)) return false
  if (way.onlyA) {
    // Somebody pushed more from another computer. Or it's a new branch where nobody did anything yet.
    const start = await mergeBase(folder, pull.baseHead, pull.head)
    return Boolean(start) && head !== start && (await mergeBase(folder, start, head)) === start
  }
  // It has everything from the pull request because it went on from there. Or because it started from the
  // main branch, after the merge.
  const main = await tipOf(look, look.mainBranch)
  const start = main && (await mergeBase(folder, main, head))
  return !start || start === pull.head || (await mergeBase(folder, start, pull.head)) !== pull.head
}

async function piece(repo, look, branch, { place, slug, isCheckedOut, pulls }) {
  const { folder } = look
  const { name, head } = branch
  // Work goes into these, so what's on one of them isn't on a branch of its own yet.
  const isLoose = !name || name === look.mainBranch || LONG_LIVED.includes(name)
  const pushed = name ? await pushedTo(look, branch) : null
  const pull = name && name !== look.mainBranch ? await pullOf(look, branch, pushed, pulls) : null
  const base = await baseOf(look, branch, { isLoose, pushed, pull })
  const work = await workOn(look, { base, head, isCheckedOut })
  const about = describePiece({ repo, look, branch, place, slug, isCheckedOut, isLoose, pushed, pull })
  if (!work) return { ...about, isEmpty: false, problem: `Git can't compare ${name ?? 'the files'} in ${repo.name} with where it started.` }
  const files = look.files.map(({ editedAt }) => editedAt ?? 0)
  return {
    ...about,
    ...work,
    isEmpty: !work.commits.length && !work.files.length,
    changedAt: Math.max(0, work.commits[0]?.date ?? 0, ...(isCheckedOut ? files : [])) || null
  }
}

/** Everything about a piece of work except what it changes. */
const describePiece = ({ repo, look, branch: { name, head }, place, slug, isCheckedOut, isLoose = false, pushed, pull }) => ({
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
  isAway: false,
  slug,
  pull,
  busy: isCheckedOut ? look.busy : null,
  into: pull?.into ?? look.mainBranch,
  uncommitted: isCheckedOut ? look.files.length : 0,
  conflicts: isCheckedOut ? look.files.filter(({ isConflict }) => isConflict).length : 0,
  fromBefore: [],
  // Until GitHub answers, nobody knows whether there's a pull request.
  github: slug ? 'unknown' : look.remotes.length ? 'elsewhere' : 'local',
  pushed,
  base: null,
  head,
  commits: [],
  files: [],
  isEmpty: true,
  changedAt: null,
  problem: null
})

/** Where this work started. */
async function baseOf(look, branch, { isLoose, pushed, pull }) {
  const { folder, head } = { folder: look.folder, head: branch.head }
  if (!head) return null
  if (pull?.state === 'merged') {
    // Its commits are in the main branch by now, so only the pull request knows where it started.
    const merged = await mergeBase(folder, pull.baseHead, head)
    if (merged) return merged
  }
  if (isLoose && branch.name) return pushed ? mergeBase(folder, pushed.head, head) : head
  return startOf(look, branch, pull?.into)
}

/** How far a branch is from where it was pushed to, and from its pull request. */
export async function distances({ folder, head, pushed, pull }) {
  const [remote, github] = await Promise.all([
    pushed && head ? apart(folder, pushed.head, head) : null,
    pull && head ? apart(folder, pull.head, head) : null
  ])
  return {
    notPushed: remote?.onlyB ?? null,
    notHere: remote?.onlyA ?? 0,
    // Null: this computer doesn't have the commit that the pull request ends in.
    notInPull: pull ? (github?.onlyB ?? null) : null,
    onlyInPull: pull ? (github?.onlyA ?? null) : null
  }
}
