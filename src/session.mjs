// Everything that's known about one project, kept between looks so that only what changed is read again.
import { realpath } from 'node:fs/promises'
import { sep } from 'node:path'
import { groupWork } from './changes.mjs'
import { filesFromBefore, runsIn, spansOf } from './collab.mjs'
import { descriptionsFor } from './descriptions.mjs'
import { askPulls } from './github.mjs'
import { multiRepoProjects } from './orca.mjs'
import { isInside, isSame } from './paths.mjs'
import { placeOf, projectAt } from './project.mjs'
import { readRepository } from './repository.mjs'
import { branchesToAsk, distances, lookEverywhere, piecesOf, slugsOf } from './work.mjs'

/** Orca's project settings seldom change, and asking for them starts a program. */
const PROJECTS_ARE_FRESH_MS = 60_000
/** GitHub counts questions, so the same one isn't asked again before this. */
const PULLS_ARE_FRESH_MS = 60_000
/** But while checks are running, the next answer is soon another one. */
const PULLS_ARE_FRESH_WHILE_MOVING_MS = 20_000
/**
 * What somebody named counts for this long, even when nothing is left of it here. After that, only while its
 * branch is still here or has an open pull request. There can be hundreds of them after some months, and
 * GitHub gives up on a question about too many.
 */
const NAMES_ARE_FRESH_MS = 30 * 24 * 60 * 60_000
const MOST_NAMED = 40

export class Session {
  /**
   * @param {string} opened The folder that's open: the original one, or a task folder.
   * @param {object} [others] What it asks, so that a test can answer instead.
   */
  constructor(opened, { ask = askPulls, projects = multiRepoProjects, runs = runsIn } = {}) {
    this.opened = opened
    this.others = { ask, projects, runs }
    this.known = { at: 0, projects: [] }
    /** What each repository looked like, by the folder of the original. */
    this.seen = new Map()
    /** What changed on disk since then. */
    this.touched = new Set()
    this.isAllTouched = false
    this.pulls = { at: null, askedAt: 0, question: '', repos: new Map(), missing: [], problem: null }
    this.found = null
    this.lastTurn = Promise.resolve()
  }

  /** One look at a time. The others wait, so nobody sees half of one. */
  inTurn(work) {
    const mine = this.lastTurn.then(work)
    this.lastTurn = mine.catch(() => {})
    return mine
  }

  /**
   * Looks at the whole project.
   * @param {{ from?: string, isWatched?: boolean, now?: number }} [how] `from` is the folder that somebody
   *   has open now, which can be another one of the same project every time. With `isWatched`, somebody calls
   *   `touch` for every file that changes, so the other repositories don't have to be read again.
   * @returns {Promise<object>} What's there, seen from that folder.
   */
  look(how = {}) {
    return this.inTurn(() => this.lookNow(how))
  }

  async lookNow({ from = this.opened, isWatched = false, now = Date.now() }) {
    if (now - this.known.at > PROJECTS_ARE_FRESH_MS) {
      const projects = await this.others.projects()
      this.known = { at: now, projects: projects ?? this.known.projects }
    }
    const project = await projectAt(await realpath(from), this.known.projects)
    this.opened = from
    const isEverything = !isWatched || this.isAllTouched
    const touched = new Set([...this.touched].map((path) => this.ownerOf(path)))
    // What changes from here on is for the next look.
    this.touched.clear()
    this.isAllTouched = false
    const seen = await Promise.all(project.repos.map(async (repo) => {
      const before = this.seen.get(repo.folder)
      const looks = !isEverything && before && !touched.has(repo.folder) && (await withSameBranches(before))
      return looks ? { ...before, repo, looks } : lookEverywhere(repo)
    }))
    this.seen = new Map(seen.map((item) => [item.repo.folder, item]))
    this.project = project
    this.descriptions = descriptionsFor(project.folder)
    this.taskRuns = await this.others.runs(this.places())
    return this.sum(now)
  }

  /** The same as `places`, before the first look. */
  async findPlaces() {
    const { folder, here, repos } = await projectAt(await realpath(this.opened), this.known.projects)
    const worktrees = await Promise.all(repos.map(async (repo) => (await readRepository(repo.folder, repo))?.worktrees ?? []))
    const places = await Promise.all(worktrees.flat().map((worktree) => placeOf(worktree.folder)))
    return [...new Set([folder, here, ...places.map(({ root }) => root)])]
  }

  /** Every folder where somebody can work on this project. */
  places() {
    const roots = [...this.seen.values()].flatMap(({ looks }) => looks.map(({ place }) => place.root)).filter(Boolean)
    return [...new Set([this.project.folder, this.project.here, ...roots])]
  }

  /** Whether somebody can work on this project in a folder. */
  hasPlace = (folder) => Boolean(this.project) && this.places().some((place) => isSame(place, folder))

  /** Puts together what's known, without looking at the repositories again. */
  async sum(now = Date.now()) {
    const { project, descriptions, taskRuns: runs, pulls } = this
    const seen = [...this.seen.values()]
    const spans = runs.flatMap((run) => spansOf(run, now))
    const isAsking = !pulls.at && !pulls.problem && !pulls.missing.length
    const read = await Promise.all(seen.map((item) => piecesOf(item, { pulls: this.pullsOf(item), wanted: this.namedIn(item.repo.name, now), spans, now })))
    const pieces = read.flatMap((item) => item.pieces)
    await Promise.all(pieces.map(async (piece) => {
      Object.assign(piece, await distances(piece))
      if (piece.uncommitted) piece.earlier = await filesFromBefore(runs, piece.folder, this.lookAt(piece.folder).files)
      if (pulls.repos.has(piece.slug)) piece.github = 'known'
      else if (isAsking && piece.github === 'unknown') piece.github = 'asking'
    }))
    this.found = {
      project,
      ...groupWork({ pieces, descriptions, runs, project, now }),
      older: read.flatMap((item) => item.older),
      problems: [...seen.map(({ repo, problem }) => ({ repo: repo.name, text: problem })), ...pieces.map(({ repo, problem }) => ({ repo, text: problem }))].filter(({ text }) => text),
      github: { at: pulls.at, missing: pulls.missing, problem: pulls.problem, isUsed: seen.some((item) => slugsOf(item).length) },
      // Who can read a repository can change, so an old answer is as good as none.
      visibility: new Map([...pulls.repos.values()].filter(({ isOld }) => !isOld).map(({ name, visibility }) => [name, visibility])),
      at: now
    }
    return this.found
  }

  lookAt = (folder) => [...this.seen.values()].flatMap(({ looks }) => looks).find(({ look }) => look.folder === folder)?.look ?? null

  /** The branches of a repository that somebody named lately, whether they're here or not. */
  namedIn(name, now) {
    const newest = (items) => items.filter(({ updatedAt }) => now - updatedAt < NAMES_ARE_FRESH_MS).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, MOST_NAMED)
    const described = newest(this.descriptions).flatMap(({ repositories }) => repositories.filter((item) => item.name === name).map(({ branch }) => branch))
    const isOfThis = (run) => run.folder === this.project.folder
    const reviewed = newest(this.taskRuns.filter(isOfThis)).flatMap(({ rounds }) => (rounds.at(-1)?.commits ?? []).filter(({ repo }) => repo === name).map(({ branch }) => branch))
    return new Set([...described, ...reviewed])
  }

  // ---- What happens meanwhile --------------------------------------------------------------------

  /** Something changed at this path. Answers whether that's in one of the repositories. */
  touch(path) {
    this.touched.add(path)
    return !this.seen.size || this.ownerOf(path) !== null
  }

  /** The repositories that have a branch checked out in one of these folders. */
  reposIn = (folders) => [...this.seen.values()].flatMap(({ looks }) => looks).map(({ look }) => look.folder).filter((path) => folders.some((folder) => isInside(path, folder)))

  touchAll() {
    this.isAllTouched = true
  }

  /** The original folder of the repository that a path belongs to. There can be thousands of paths, so this only compares text. */
  ownerOf(path) {
    const text = comparable(path)
    let owner = null
    let longest = 0
    for (const { repo, looks } of this.seen.values()) {
      for (const { look } of looks) {
        const folder = comparable(look.folder)
        if (folder.length > longest && text.startsWith(folder) && (text.length === folder.length || text[folder.length] === sep)) [owner, longest] = [repo.folder, folder.length]
      }
    }
    return owner
  }

  // ---- GitHub ----------------------------------------------------------------------------------

  /** The question for GitHub: which branches, in every repository that's there. */
  async question(now) {
    const bySlug = new Map()
    const heads = []
    for (const item of this.seen.values()) {
      const branches = await branchesToAsk(item, this.namedIn(item.repo.name, now))
      for (const slug of slugsOf(item)) {
        bySlug.set(slug, new Set([...(bySlug.get(slug) ?? []), ...branches.map(({ name }) => name)]))
        heads.push(...branches.map(({ name, head }) => [slug, name, head]))
      }
    }
    const wanted = [...bySlug].map(([slug, branches]) => ({ slug, branches: [...branches] }))
    // Every push changes this, and then there's something new to know.
    return { wanted, mark: JSON.stringify([wanted.map(({ slug }) => slug), heads]) }
  }

  /**
   * Asks GitHub when there can be something new. What it said before stays when it doesn't answer.
   * @returns {Promise<boolean>} Whether it asked.
   */
  async askGitHub({ isUrgent = false, now = Date.now() } = {}) {
    const { wanted, mark } = await this.question(now)
    const isMoving = [...this.pulls.repos.values()].some(({ pulls }) => pulls.some(({ state, checks }) => (state === 'open' || state === 'draft') && ['running', 'waiting'].includes(checks.state)))
    const isFresh = mark === this.pulls.question && now - this.pulls.askedAt < (isMoving ? PULLS_ARE_FRESH_WHILE_MOVING_MS : PULLS_ARE_FRESH_MS)
    if (!wanted.length || (isFresh && !isUrgent)) return false
    Object.assign(this.pulls, { question: mark, askedAt: now })
    const { repos, missing, problem } = await this.others.ask(wanted).catch(({ message }) => ({ repos: new Map(), missing: [], problem: `Couldn't read what GitHub answered. ${message}` }))
    // Something can have happened there since, so these are only good to look at.
    const before = [...this.pulls.repos].map(([slug, repo]) => [slug, { ...repo, isOld: true }])
    this.pulls = {
      ...this.pulls,
      at: repos.size ? now : this.pulls.at,
      repos: problem ? new Map([...before, ...repos]) : repos,
      missing: problem && !repos.size ? this.pulls.missing : missing,
      problem
    }
    await this.inTurn(() => this.sum(now))
    return true
  }

  pullsOf(item) {
    const known = slugsOf(item).map((slug) => this.pulls.repos.get(slug)).filter(Boolean)
    const names = new Set(known.map(({ name }) => name.toLowerCase()))
    // Somebody else's copy of the repository can have a branch with the same name.
    return known.flatMap(({ name, pulls, isOld = false }) => pulls.map((pull) => ({ ...pull, repo: name, isOld }))).filter(({ from }) => from && names.has(from.toLowerCase()))
  }
}

/** Windows doesn't care about capitals. */
const comparable = (path) => (process.platform === 'win32' ? path.toLowerCase() : path)

/**
 * The looks from before, when every branch and worktree is still where it was. Otherwise null. This reads
 * files and starts nothing. What it read replaces the rest: Git can have put its branches in another file.
 */
async function withSameBranches({ repo, looks }) {
  const now = await Promise.all(looks.map(({ look }) => readRepository(look.folder, repo)))
  const mark = (look) => look && JSON.stringify([look.branch, look.head, look.busy, look.mainBranch, look.remotes, look.branches.map(({ name, head, upstream }) => [name, head, upstream]), look.worktrees])
  const isSame = looks.length > 0 && now.every((look, index) => look && mark(look) === mark(looks[index].look))
  return isSame ? looks.map(({ look, place }, index) => ({ place, look: { ...look, ...now[index] } })) : null
}
