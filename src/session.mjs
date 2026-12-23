// Everything that's known about one project, kept between looks so that only what changed is read again.
import { realpath } from 'node:fs/promises'
import { sep } from 'node:path'
import { groupWork, repoOf } from './changes.mjs'
import { filesFromBefore, runsIn, spansOf } from './collab.mjs'
import { descriptionsFor } from './descriptions.mjs'
import { sinceLastCommit } from './git.mjs'
import { askPulls, gitHubRepo, learnHosts } from './github.mjs'
import { projectsInOrca } from './orca.mjs'
import { isInside, isSame, keyOf } from './paths.mjs'
import { placeOf, projectAt } from './project.mjs'
import { readRepository } from './repository.mjs'
import { branchesToAsk, distances, isFresh, isOpen, lookEverywhere, piecesOf, slugsOf } from './work.mjs'

/** Orca's project settings seldom change, and asking for them starts a program. */
const PROJECTS_ARE_FRESH_MS = 60_000
/** But while Orca starts, it doesn't answer. */
const ASK_ORCA_AGAIN_MS = 10_000
/** GitHub counts questions, so the same one isn't asked again before this. */
const PULLS_ARE_FRESH_MS = 60_000
/** But while checks are running, the next answer is soon another one. */
const PULLS_ARE_FRESH_WHILE_MOVING_MS = 20_000
/**
 * What somebody named counts for this long, even when nothing is left of it here. After that, only while
 * something of the same change is still open. There can be hundreds of them after some months, and GitHub gives
 * up on a question about too many.
 */
const NAMES_ARE_FRESH_MS = 30 * 24 * 60 * 60_000
const MOST_NAMED = 40

export class Session {
  /**
   * @param {string} opened The folder that's open: the original one, or a task folder.
   * @param {object} [others] What it asks, so that a test can answer instead.
   */
  constructor(opened, { ask = askPulls, projects = projectsInOrca, runs = runsIn } = {}) {
    this.opened = opened
    this.others = { ask, projects, runs }
    this.known = { until: 0, projects: [] }
    /** What each repository looked like, by the folder of the original. */
    this.seen = new Map()
    /** What changed on disk since then. */
    this.touched = new Set()
    this.isAllTouched = false
    this.pulls = { at: null, askedAt: 0, question: '', repos: new Map(), missing: [], problem: null }
    this.descriptions = []
    this.taskRuns = []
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

  async projectOf(folder, now) {
    if (now > this.known.until) {
      const projects = await this.others.projects()
      this.known = { until: now + (projects ? PROJECTS_ARE_FRESH_MS : ASK_ORCA_AGAIN_MS), projects: projects ?? this.known.projects }
    }
    return projectAt(await realpath(folder), this.known.projects)
  }

  async lookNow({ from = this.opened, isWatched = false, now = Date.now() }) {
    const project = await this.projectOf(from, now)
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
    await learnHosts(seen.flatMap(({ looks: [first] }) => first?.look.remotes ?? []).map(({ url }) => url))
    this.seen = new Map(seen.map((item) => [item.repo.folder, item]))
    this.project = project
    this.descriptions = descriptionsFor(project.folder, project.id)
    this.taskRuns = await this.others.runs(this.places())
    return this.sum(now)
  }

  /** The same as `places`, before the first look. */
  async findPlaces(now = Date.now()) {
    const { folder, here, repos } = await this.projectOf(this.opened, now)
    const worktrees = await Promise.all(repos.map(async (repo) => (await readRepository(repo.folder, repo))?.worktrees ?? []))
    const places = await Promise.all(worktrees.flat().map((worktree) => placeOf(worktree.folder)))
    return [...new Set([folder, here, ...places.map(({ root }) => root)])]
  }

  /** Every folder where somebody works on one of these repositories, or only the ones that say yes to this. */
  places(isIts = () => true) {
    const roots = [...this.seen.values()].flatMap(({ looks }) => looks.map(({ place }) => place)).filter((place) => place.root && isIts(place)).map(({ root }) => root)
    return [...new Set([this.project.folder, this.project.here, ...roots])]
  }

  /** Whether a folder is one of this project's. A task of another project can have some of the same repositories. */
  hasPlace = (folder) => Boolean(this.project) && this.places(({ project }) => !project || project === this.project.id).some((place) => isSame(place, folder))

  /** Puts together what's known, without looking at the repositories again. */
  async sum(now = Date.now()) {
    const { project, descriptions, taskRuns: runs, pulls } = this
    const seen = [...this.seen.values()]
    const spans = runs.flatMap((run) => spansOf(run, now))
    const named = this.named(now)
    const { wanted } = await this.question(named, now)
    const read = await Promise.all(seen.map((item) => piecesOf(item, { pulls: this.pullsOf(item), wanted: named.get(item.repo.name), spans, now })))
    const pieces = read.flatMap((item) => item.pieces)
    await Promise.all(read.flatMap((item, index) => item.pieces.map(async (piece) => {
      Object.assign(piece, await distances(piece))
      if (piece.uncommitted) {
        const look = this.lookAt(piece.folder)
        piece.earlier = await filesFromBefore(runs, piece.folder, look.files)
        // A commit of the branch can have changed the same files.
        if (piece.commits.length && Object.values(piece.earlier).some(({ length }) => length)) piece.sinceHead = await sinceLastCommit(look)
      }
      if (piece.slug) piece.github = this.answerAbout(piece, slugsOf(seen[index]), wanted)
    })))
    const slugs = new Map(seen.map((item) => [item.repo.name, slugsOf(item)]))
    const gitHubAbout = (repo, branch) => (slugs.get(repo)?.length ? this.answerAbout({ slug: slugs.get(repo)[0], branch }, slugs.get(repo), wanted) : 'local')
    this.found = {
      project,
      ...groupWork({ pieces, descriptions, runs, project, now, gitHubAbout }),
      older: read.flatMap((item) => item.older),
      problems: [...seen.map(({ repo, problem }) => ({ repo: repo.name, text: problem })), ...pieces.map(({ repo, problem }) => ({ repo, text: problem }))].filter(({ text }) => text),
      github: { at: pulls.at, missing: pulls.missing, problem: pulls.problem, isUsed: seen.some((item) => slugsOf(item).length) },
      // Who can read a repository can change, so an old answer is as good as none.
      visibility: new Map([...pulls.repos].filter(([, { isOld }]) => !isOld).flatMap(([slug, { name, visibility }]) => [[slug, visibility], [name, visibility]])),
      at: now
    }
    return this.found
  }

  lookAt = (folder) => [...this.seen.values()].flatMap(({ looks }) => looks).find(({ look }) => look.folder === folder)?.look ?? null

  /**
   * The branches that agents and reviews named, whether they're here or not.
   * @returns {Map<string, Map<string, { since: number, commits: { id: string, base: string | null }[] }>>} By the
   *   name of the repository and of the branch: since when, and the commits that a review was about.
   */
  named(now) {
    const seen = [...this.seen.values()]
    const open = new Map(seen.map((item) => {
      const here = item.looks.flatMap(({ look }) => look.branches.filter((branch) => branch.name === look.branch || isFresh(branch, now)))
      return [item.repo.name, new Set([...here.map(({ name }) => name), ...this.pullsOf(item).filter(isOpen).map(({ branch }) => branch)])]
    }))
    const names = new Map(seen.flatMap(({ repo, looks }) => looks.map(({ look }) => [keyOf(look.folder), repo.name])))
    // One that's still open comes first, and then all of it counts.
    const newest = (items) => items
      .map((item) => ({ ...item, isOpen: item.parts.some(({ name, branch }) => open.get(name)?.has(branch)) }))
      .filter((item) => item.isOpen || now - item.updatedAt < NAMES_ARE_FRESH_MS)
      .sort((a, b) => Number(b.isOpen) - Number(a.isOpen) || b.updatedAt - a.updatedAt)
      .slice(0, MOST_NAMED)
    const described = this.descriptions.map(({ repositories, ...item }) => ({ ...item, parts: repositories }))
    const reviewed = this.taskRuns.map((run) => ({ ...run, parts: (run.rounds.at(-1)?.commits ?? []).map((commit) => ({ ...commit, name: repoOf(run, commit, names, this.project) })) }))
    const found = new Map(seen.map(({ repo }) => [repo.name, new Map()]))
    for (const { createdAt, parts } of [...newest(described), ...newest(reviewed)]) {
      for (const { name, branch, id, base } of parts) {
        const known = found.get(name)?.get(branch) ?? { since: createdAt, commits: [] }
        found.get(name)?.set(branch, { since: Math.min(known.since, createdAt), commits: id ? [...known.commits, { id, base }] : known.commits })
      }
    }
    return found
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
    const text = keyOf(path)
    let owner = null
    let longest = 0
    for (const { repo, looks } of this.seen.values()) {
      for (const { look } of looks) {
        const folder = keyOf(look.folder)
        if (folder.length > longest && text.startsWith(folder) && (text.length === folder.length || text[folder.length] === sep)) [owner, longest] = [repo.folder, folder.length]
      }
    }
    return owner
  }

  // ---- GitHub ----------------------------------------------------------------------------------

  /** The question for GitHub: which branches, in every repository that's there. */
  async question(named, now) {
    const bySlug = new Map()
    const heads = []
    for (const item of this.seen.values()) {
      const branches = await branchesToAsk(item, named.get(item.repo.name), now)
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
    const { wanted, mark } = await this.question(this.named(now), now)
    const isMoving = [...this.pulls.repos.values()].some(({ pulls }) => pulls.some(({ state, checks }) => (state === 'open' || state === 'draft') && ['running', 'waiting'].includes(checks.state)))
    const isFresh = mark === this.pulls.question && now - this.pulls.askedAt < (isMoving ? PULLS_ARE_FRESH_WHILE_MOVING_MS : PULLS_ARE_FRESH_MS)
    if (!wanted.length || (isFresh && !isUrgent)) return false
    Object.assign(this.pulls, { question: mark, askedAt: now })
    const { repos, missing, problem } = await this.others.ask(wanted).catch(({ message }) => ({ repos: new Map(), missing: [], problem: `Couldn't read what GitHub answered. ${message}` }))
    for (const { slug, branches } of wanted) if (repos.has(slug)) repos.get(slug).asked = new Set(branches)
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

  /**
   * What GitHub said about the branch of some work: `known` means that it did, also when there's no pull request.
   * It can be about to say it, and nobody asks about every branch.
   */
  answerAbout({ slug, branch, pushed, pull, isLoose, isOver }, slugs, wanted) {
    const { repos, missing, problem } = this.pulls
    const name = pushed?.name ?? branch
    // What's on a shared branch needs no pull request.
    const isKnown = pull || isLoose || isOver || slugs.every((other) => missing.includes(other) || repos.get(other)?.asked.has(name))
    if (repos.has(slug) && isKnown) return 'known'
    return !problem && !missing.includes(slug) && wanted.some((item) => item.slug === slug && item.branches.includes(name)) ? 'asking' : 'unknown'
  }

  /** The pull requests of a repository, with the names of the remotes here that each one comes from and goes to. */
  pullsOf({ looks }) {
    // GitHub still knows a repository under its old name, so two remotes can be the same one.
    const repos = new Map()
    for (const { name, url } of looks[0]?.look.remotes ?? []) {
      const answer = this.pulls.repos.get(gitHubRepo(url))
      const key = answer?.name.toLowerCase()
      if (answer) repos.set(key, { ...answer, remotes: [...(repos.get(key)?.remotes ?? []), name] })
    }
    // Somebody else's copy of the repository can have a branch with the same name.
    return [...repos.values()]
      .flatMap(({ name, pulls, remotes, isOld = false }) => pulls.map((pull) => ({ ...pull, repo: name, isOld, toRemotes: remotes, fromRemotes: repos.get(pull.from?.toLowerCase())?.remotes ?? [] })))
      .filter(({ fromRemotes }) => fromRemotes.length)
  }
}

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
