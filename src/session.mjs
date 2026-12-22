// Everything that's known about one project, kept between looks so that only what changed is read again.
import { realpath } from 'node:fs/promises'
import { groupWork } from './changes.mjs'
import { filesFromBefore, runsIn } from './collab.mjs'
import { descriptionsFor } from './descriptions.mjs'
import { askPulls } from './github.mjs'
import { multiRepoProjects } from './orca.mjs'
import { isInside, wayTo } from './paths.mjs'
import { projectAt } from './project.mjs'
import { readRepository } from './repository.mjs'
import { branchesToAsk, distances, lookEverywhere, piecesOf, slugsOf } from './work.mjs'

/** Orca's project settings seldom change, and asking for them starts a program. */
const PROJECTS_ARE_FRESH_MS = 60_000
/** GitHub counts questions, so the same one isn't asked again before this. */
const PULLS_ARE_FRESH_MS = 60_000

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
    /** The ones that something happened to since then. */
    this.dirty = new Set()
    this.pulls = { at: null, askedAt: 0, question: '', repos: new Map(), missing: [], problem: null }
    this.found = null
  }

  /**
   * Looks at the whole project.
   * @param {{ isWatched?: boolean, now?: number }} [how] With \`isWatched\`, somebody calls \`touch\` for every
   *   file that changes, so the other repositories don't have to be read again.
   */
  async look({ isWatched = false, now = Date.now() } = {}) {
    if (now - this.known.at > PROJECTS_ARE_FRESH_MS) {
      const projects = await this.others.projects()
      this.known = { at: now, projects: projects ?? this.known.projects }
    }
    const project = await projectAt(await realpath(this.opened), this.known.projects)
    const dirty = new Set(this.dirty)
    this.dirty.clear()
    const seen = await Promise.all(project.repos.map(async (repo) => {
      const before = this.seen.get(repo.folder)
      const isSame = isWatched && before && !dirty.has(repo.folder) && (await hasSameBranches(before))
      return isSame ? { ...before, repo } : lookEverywhere(repo)
    }))
    this.seen = new Map(seen.map((item) => [item.repo.folder, item]))
    this.project = project
    this.descriptions = descriptionsFor(project.folder)
    this.taskRuns = await this.others.runs(this.places())
    return this.sum(now)
  }

  /** Every folder where somebody can work on this project. */
  places() {
    const roots = [...this.seen.values()].flatMap(({ looks }) => looks.map(({ place }) => place.root)).filter(Boolean)
    return [...new Set([this.project.folder, this.project.here, ...roots])]
  }

  /** Puts together what's known, without looking at the repositories again. */
  async sum(now = Date.now()) {
    const { project, descriptions, taskRuns: runs, pulls } = this
    const seen = [...this.seen.values()]
    const read = await Promise.all(seen.map((item) => piecesOf(item, { pulls: this.pullsOf(item), wanted: this.namedIn(item.repo.name), now })))
    const pieces = read.flatMap((item) => item.pieces)
    await Promise.all(pieces.map(async (piece) => Object.assign(piece, await distances(piece), { fromBefore: await this.fromBefore(piece) })))
    this.found = {
      project,
      ...groupWork({ pieces, descriptions, runs, project }),
      older: read.flatMap((item) => item.older),
      problems: [...seen, ...pieces].map(({ problem }) => problem).filter(Boolean),
      github: { at: pulls.at, missing: pulls.missing, problem: pulls.problem, isUsed: seen.some((item) => slugsOf(item).length) },
      visibility: new Map([...pulls.repos].map(([slug, { visibility }]) => [slug, visibility])),
      at: now
    }
    return this.found
  }

  /** What somebody had already changed there before a task started isn't part of it. */
  async fromBefore({ folder, isCheckedOut, uncommitted }) {
    if (!isCheckedOut || !uncommitted) return []
    const run = this.taskRuns.find((item) => isInside(folder, item.folder))
    return run ? filesFromBefore(run, wayTo(folder, run.folder), folder, this.lookAt(folder).files) : []
  }

  lookAt = (folder) => [...this.seen.values()].flatMap(({ looks }) => looks).find(({ look }) => look.folder === folder)?.look ?? null

  /** The branches of a repository that somebody named, whether they're here or not. */
  namedIn(name) {
    const described = this.descriptions.flatMap(({ repositories }) => repositories.filter((item) => item.name === name).map(({ branch }) => branch))
    const isOfThis = (run) => run.folder === this.project.folder
    const reviewed = this.taskRuns.filter(isOfThis).flatMap(({ rounds }) => (rounds.at(-1)?.commits ?? []).filter(({ repo }) => repo === name).map(({ branch }) => branch))
    return new Set([...described, ...reviewed])
  }

  // ---- What happens meanwhile --------------------------------------------------------------------

  /** Something changed at this path. Answers whether that's in one of the repositories. */
  touch(path) {
    let owner = null
    let deepest = 0
    for (const { repo, looks } of this.seen.values()) {
      for (const { look } of looks) {
        if (look.folder.length > deepest && isInside(path, look.folder)) [owner, deepest] = [repo, look.folder.length]
      }
    }
    if (owner) this.dirty.add(owner.folder)
    return Boolean(owner)
  }

  touchAll() {
    for (const folder of this.seen.keys()) this.dirty.add(folder)
  }

  // ---- GitHub ----------------------------------------------------------------------------------

  /** The question for GitHub: which branches, in every repository that's there. */
  async question() {
    const bySlug = new Map()
    const heads = []
    for (const item of this.seen.values()) {
      const branches = await branchesToAsk(item, this.namedIn(item.repo.name))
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
    const { wanted, mark } = await this.question()
    const isFresh = mark === this.pulls.question && now - this.pulls.askedAt < PULLS_ARE_FRESH_MS
    if (!wanted.length || (isFresh && !isUrgent)) return false
    Object.assign(this.pulls, { question: mark, askedAt: now })
    const { repos, missing, problem } = await this.others.ask(wanted)
    this.pulls = {
      ...this.pulls,
      at: repos.size ? now : this.pulls.at,
      repos: problem ? new Map([...this.pulls.repos, ...repos]) : repos,
      missing: problem && !repos.size ? this.pulls.missing : missing,
      problem
    }
    await this.sum(now)
    return true
  }

  pullsOf(item) {
    const known = slugsOf(item).map((slug) => this.pulls.repos.get(slug)).filter(Boolean)
    const names = new Set(known.map(({ name }) => name.toLowerCase()))
    // Somebody else's copy of the repository can have a branch with the same name.
    return known.flatMap(({ pulls }) => pulls).filter(({ from }) => from && names.has(from.toLowerCase()))
  }
}

/** Whether every branch and worktree is still where it was. This reads files and starts nothing. */
async function hasSameBranches({ repo, looks }) {
  if (!looks.length) return false
  const now = await Promise.all(looks.map(({ look }) => readRepository(look.folder, repo)))
  const mark = (look) => look && JSON.stringify([look.branch, look.head, look.busy, look.mainBranch, look.remotes, look.branches.map(({ name, head, upstream }) => [name, head, upstream]), look.worktrees])
  return now.every((look, index) => look && mark(look) === mark(looks[index].look))
}
