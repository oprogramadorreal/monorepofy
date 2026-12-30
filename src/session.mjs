// Everything that's known about one project, kept between looks so that only what changed is read again.
import { existsSync } from 'node:fs'
import { realpath } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { groupWork, repoOf } from './changes.mjs'
import { changedSince, filesFromBefore, isRunning, reposOf, runsWhere, spansOf, withoutFolder } from './collab.mjs'
import { allDescriptions, isFor, withNamesIn } from './descriptions.mjs'
import { identityOf, isMoved } from './disk.mjs'
import { hasCommits, isRepository, sinceLastCommit } from './git.mjs'
import { askCommits, askPulls, gitHubRepo, learnHosts } from './github.mjs'
import { projectsInOrca } from './orca.mjs'
import { isInside, isSame, keyOf } from './paths.mjs'
import { Problem } from './problem.mjs'
import { membersOf, placeOf, projectAt } from './project.mjs'
import { readRepository } from './repository.mjs'
import { standingOf, unreadable } from './standing.mjs'
import { branchesToAsk, distances, hasCommit, isAtGoal, isFresh, isOpen, lookEverywhere, piecesOf, slugsOf, takersOf } from './work.mjs'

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
/** The most pull requests to ask GitHub for a list of their commits at once. The others have their turn the next time. */
const MOST_LISTS = 100
/** How many times to ask where a branch went that a pull request went into. People don't stack more than that. */
const MOST_STEPS = 3

/** What there is for a path, or for the nearest folder around it. There can be thousands of paths, so this only compares text. */
function nearestIn(byKey, path) {
  for (let at = keyOf(path); ; at = dirname(at)) {
    const found = byKey.get(at)
    if (found || at === dirname(at)) return found ?? null
  }
}

export class Session {
  /**
   * @param {string} opened The folder that's open: the original one, or a task folder.
   * @param {object} [others] What it asks, so that a test can answer instead.
   */
  constructor(opened, { ask = askPulls, askCommits: askList = askCommits, projects = projectsInOrca, runs = runsWhere } = {}) {
    this.opened = opened
    this.others = { ask, askCommits: askList, projects, runs }
    this.known = { until: 0, projects: [], groups: [], members: new Map(), hasAnswered: false }
    /** The question to Orca that has no answer yet. */
    this.asking = null
    /** What each repository looked like, by the folder of the original. */
    this.seen = new Map()
    /** Every folder where one of them is checked out, see `keyOf`: which one it is, and in what kind of place. */
    this.checkouts = new Map()
    /** Which folder each one was that somebody had open, at that look, see `identityOf`. */
    this.opens = new Map()
    /** What changed on disk since then. */
    this.touched = new Set()
    this.isAllTouched = false
    /** What GitHub said. Every question has a number, and `turn` is the one of the newest that has an answer. */
    this.pulls = { turn: 0, at: null, askedAt: 0, question: '', repos: new Map(), missing: [], problem: null }
    this.questions = 0
    /** The commits that a pull request adds, as GitHub sees it, by what they were compared with, see `listOf`. */
    this.lists = new Map()
    this.descriptions = []
    this.taskRuns = []
    /** The commits that their reviews were about. */
    this.reviewed = new Set()
    /** What's from other projects: the branches here that somebody described there, and their tasks. */
    this.fromOthers = { branches: [], runs: [] }
    /** Every piece of work, as it was before anything put them together. */
    this.pieces = []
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
   * @param {{ from?: string, isWatched?: boolean, isSure?: boolean | 'any', now?: number }} [how] `from` is the folder that somebody
   *   has open now, which can be another one of the same project every time. With `isWatched`, somebody calls
   *   `touch` for every file that changes, so the other repositories don't have to be read again. With `isSure`, a
   *   group has to have these repositories right now: anybody can move one out of it in Orca's sidebar. With `'any'`, that's
   *   also so for a group that isn't one project.
   * @returns {Promise<object>} What's there, seen from that folder.
   */
  look(how = {}) {
    return this.inTurn(() => this.lookNow(how))
  }

  async projectOf(folder, now = Date.now()) {
    if (now > this.known.until) {
      // Several can need it at the same time, and one answer is enough.
      this.asking ??= this.others.projects().finally(() => (this.asking = null))
      const answer = await this.asking
      const [projects, groups] = answer ? [false, true].map((isIt) => answer.filter(({ isGroup = false }) => isGroup === isIt)) : [this.known.projects, this.known.groups]
      /** Which of them chose a folder as one of their repositories, by `keyOf` that. */
      const members = Map.groupBy(projects.flatMap(({ id, members: chosen }) => (chosen ?? []).map((member) => ({ id, key: keyOf(member.folder) }))), ({ key }) => key)
      this.known = { until: now + (answer ? PROJECTS_ARE_FRESH_MS : ASK_ORCA_AGAIN_MS), projects, groups, members, answeredAt: answer ? now : null, hasAnswered: Boolean(answer) || this.known.hasAnswered }
    }
    return projectAt(await realpath(folder), [...this.known.projects, ...this.known.groups])
  }

  async lookNow({ from = this.opened, isWatched = false, isSure = false, now = Date.now() }) {
    this.opens.set(keyOf(from), identityOf(from))
    let project = await this.projectOf(from, now)
    const isAboutGroup = (isSure && project.isGroup) || (isSure === 'any' && project.group)
    if (isAboutGroup && this.known.answeredAt !== now) {
      this.askOrcaAgain()
      project = await this.projectOf(from, now)
      if (this.known.answeredAt !== now) throw new Problem("Orca doesn't say right now which repositories are in this group. Try again in a moment.")
    }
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
    this.checkouts = new Map(seen.flatMap(({ repo, looks, unreadable }) => [
      ...looks.map(({ look, place }) => ({ folder: look.folder, place })),
      ...unreadable
    ].map(({ folder, place }) => [keyOf(folder), { repo, folder, place }])))
    const described = Map.groupBy(allDescriptions(), isFor(project.folder, project.id, this.otherProjects()))
    const ofThis = described.get(true) ?? []
    this.descriptions = project.isGroup ? withNamesIn(project.repos, ofThis) : ofThis
    // One runs in a folder of this project, or in a smaller one, and everything that it's about is this project's. Once a
    // task folder is gone, only what an agent described in there still says whose it was.
    const ours = new Set(this.places(this.isOurs).map(keyOf))
    const tasks = new Map(this.descriptions.filter(({ place }) => place).map(({ place }) => [keyOf(place), place]))
    const isLeft = ({ folder }) => nearestIn(tasks, folder) !== null && !existsSync(folder)
    const runs = Map.groupBy(await this.others.runs(), (run) => ours.has(keyOf(run.folder)) || this.isAboutOurs(run) || isLeft(run))
    this.taskRuns = (runs.get(true) ?? []).map((run) => (isLeft(run) ? withoutFolder(run) : run))
    this.reviewed = new Set(this.taskRuns.flatMap(({ rounds }) => rounds.flatMap(({ commits }) => commits.map(({ id }) => id))))
    this.fromOthers = { branches: (described.get(false) ?? []).flatMap((item) => this.branchesIn(item)), runs: runs.get(false) ?? [] }
    return this.sum(now)
  }

  /** The same as `folders`, before the first look. */
  async findFolders(now = Date.now()) {
    const project = await this.projectOf(this.opened, now)
    const { repos } = project
    const worktrees = await Promise.all(repos.map(async (repo) => (await readRepository(repo.folder, repo))?.worktrees ?? []))
    const places = await Promise.all(worktrees.flat().map((worktree) => placeOf(worktree.folder)))
    return [...homesOf(project), ...repos.map((repo) => repo.folder), ...places.map(({ root }) => root)]
  }

  /** Every folder where something can happen. A repository of the project can be outside of its folder. */
  folders = () => [...this.places(), ...this.project.repos.map(({ folder }) => folder)]

  /** Every folder where somebody works on one of these repositories, or only the ones that say yes to this. */
  places(isIts = () => true) {
    const roots = [...this.seen.values()].flatMap(({ looks }) => looks.map(({ place }) => place)).filter((place) => place.root && isIts(place)).map(({ root }) => root)
    return [...new Set([...homesOf(this.project), ...roots])]
  }

  // ---- What's from another project -------------------------------------------------------------
  // Two projects can have the same repository. Then both see the work in it, but what else a task of the other one
  // is about is nobody's business here. This only says that there's more to know, see `alsoIn`. Without a word from
  // Orca, nobody knows whose task it is.

  /** The IDs of the other projects in Orca. They can have the same folder as this one, and other repositories in it. */
  otherProjects = () => [...this.known.projects, ...this.known.groups].map(({ id }) => id).filter((id) => id !== this.project.id)

  /**
   * Whether a place is this project's. A worktree that somebody made by hand can be in a repository that another one
   * chose, or be that one. It can also be in the folder of another one, and that says something unless this project is in
   * there too.
   */
  isOurs = ({ root, project }) => {
    const { id, folder, isGroup, repos } = this.project
    if (project) return project === id
    if (!root) return true
    const isMember = new Set(repos.map((repo) => keyOf(repo.folder)))
    for (let at = keyOf(root); !isMember.has(at); at = dirname(at)) {
      if (this.known.members.get(at)?.some((member) => member.id !== id)) return false
      if (at === dirname(at)) break
    }
    const homes = isGroup ? repos.map((repo) => repo.folder) : [folder]
    return !this.known.projects.some((other) => other.id !== id && isInside(root, other.folder) && !homes.some((home) => isInside(home, other.folder)))
  }

  /** Whether everything that a task of Adversarial Collab is about is in a checkout of this project. */
  isAboutOurs(run) {
    const repos = reposOf(run)
    return repos.length > 0 && repos.every((repo) => {
      const folder = join(run.folder, repo)
      const checkout = this.checkoutOf(folder)
      if (!checkout || !this.isOurs(checkout.place)) return false
      // Another repository can be inside of one.
      for (let at = folder; !isSame(at, checkout.folder); at = dirname(at)) if (isRepository(at)) return false
      return true
    })
  }

  /** Whether a folder is one of this project's. A repository of a group can also be in a project, and then that one counts. */
  hasPlace = (folder) => Boolean(this.project) && this.places(this.isOurs).some((place) => isSame(place, folder)) && !(this.project.isGroup && this.known.members.has(keyOf(this.ownerOf(folder) ?? folder)))

  /** A place as this project can see it. */
  shown = (place) => (this.isOurs(place) ? place : { ...place, root: null, name: null, elsewhere: this.project.id ? 'another project' : 'another workspace' })

  /** The branches of repositories in this project that somebody described in another one. */
  branchesIn({ project: folder, projectId, repositories, earlier }) {
    const project = [...this.known.projects, ...this.known.groups].find(({ id }) => id === projectId)
    // What was planned in a project that isn't in Orca anymore is over.
    if (projectId !== null && !project && this.known.hasAnswered) return []
    const members = project ? membersOf(project) : []
    // In a group, only the folder says which one it was.
    const repoHere = ({ name, folder: own }) => (own ? [own] : [members.find((member) => member.name === name)?.folder, join(folder, name), basename(folder) === name && folder])
      .map((path) => path && this.checkouts.get(keyOf(path))?.repo.name).find(Boolean)
    return [repositories, ...earlier.map((item) => item.repositories)].flat().map((part) => ({ repo: repoHere(part), branch: part.branch })).filter(({ repo }) => repo)
  }

  /**
   * Whether another project has a say in a pull request, and why that's known: it's in a `place` of that one, somebody
   * `described` it there, or a `task` there is about it.
   */
  alsoIn(piece, now) {
    const { repo, branch, place, pull } = piece
    if (place?.elsewhere) return { where: place.elsewhere, how: 'place' }
    const { branches, runs } = this.fromOthers
    if (branches.some((item) => item.repo === repo && [branch, pull?.branch].includes(item.branch))) return { where: 'another project', how: 'described' }
    const isAbout = (run) => (run.rounds.at(-1)?.commits ?? []).some(({ id }) => hasCommit(piece, id)) || (isRunning(run, now) && changedSince(run, [piece]).length > 0)
    // Once its folder is gone, nobody can tell whose task it was.
    return runs.some((run) => isAbout(run) && existsSync(run.folder)) ? { where: 'another project', how: 'task' } : null
  }

  /** The repository in a folder, as `repoOf` wants to know it. */
  repoAt = (folder) => this.checkouts.get(keyOf(folder))?.repo.name ?? (isRepository(folder) ? null : undefined)

  /** A folder that somebody had open, and every checkout, as they saw them last, see `isMoved`. Null when nobody looked from there. */
  seenFrom(folder) {
    const identity = this.opens.get(keyOf(folder))
    const checkouts = [...this.seen.values()].flatMap(({ looks }) => looks.map(({ look }) => ({ folder: look.folder, identity: look.identity })))
    return identity === undefined ? null : { folder, identity, checkouts }
  }

  /** Puts together what's known, without looking at the repositories again. */
  async sum(now = Date.now()) {
    const { project, descriptions, taskRuns: runs, pulls } = this
    const seen = [...this.seen.values()].map((item) => ({ ...item, looks: item.looks.map(({ look, place }) => ({ look, place: this.shown(place) })) }))
    const spans = runs.flatMap((run) => spansOf(run, now))
    const named = this.named(now)
    const { wanted } = await this.question(named, now)
    const read = await Promise.all(seen.map((item) => piecesOf(item, { pulls: this.everyPullOf(item), wanted: named.get(item.repo.name), spans, now })))
    const pieces = (this.pieces = read.flatMap((item) => item.pieces))
    await Promise.all(read.flatMap((item, index) => item.pieces.map(async (piece) => {
      Object.assign(piece, await distances(piece))
      if (piece.uncommitted) {
        const look = this.lookAt(piece.folder)
        piece.earlier = await filesFromBefore(runs, look)
        // A commit of the branch can have changed the same files.
        if (piece.commits.length && Object.values(piece.earlier).some(({ length }) => length)) piece.sinceHead = await sinceLastCommit(look)
      }
      if (piece.slug) piece.github = this.answerAbout(piece, slugsOf(seen[index]), wanted)
      if (piece.pull && isOpen(piece.pull)) piece.alsoIn = this.alsoIn(piece, now)
    })))
    const slugs = new Map(seen.map((item) => [item.repo.name, slugsOf(item)]))
    const isUnread = new Set(seen.filter(({ looks }) => !looks.length).map(({ repo }) => repo.name))
    const gitHubAbout = (repo, branch) => {
      if (isUnread.has(repo)) return 'unreadable'
      return slugs.get(repo)?.length ? this.answerAbout({ slug: slugs.get(repo)[0], branch }, slugs.get(repo), wanted) : 'local'
    }
    this.found = {
      project,
      ...groupWork({ pieces, descriptions, runs, project, now, gitHubAbout, repoAt: this.repoAt }),
      standings: await Promise.all(seen.filter(({ repo }) => repo.checkout).map((item) => this.standingIn(item))),
      older: read.flatMap((item) => item.older),
      problems: [...seen.map((item) => ({ repo: item.repo.name, text: this.problemIn(item) })), ...pieces.map(({ repo, problem }) => ({ repo, text: problem }))].filter(({ text }) => text),
      github: { at: pulls.at, missing: pulls.missing, problem: pulls.problem, isUsed: seen.some((item) => slugsOf(item).length) },
      // Who can read a repository can change, so an old answer is as good as none.
      visibility: new Map([...pulls.repos].filter(([, { isOld }]) => !isOld).flatMap(([slug, { name, visibility }]) => [[slug, visibility], [name, visibility]])),
      at: now
    }
    return this.found
  }

  /** How a repository stands in the folder that's open, see `standingOf`. */
  async standingIn({ repo, looks }) {
    const here = looks.find(({ look }) => isSame(look.folder, repo.checkout))?.look
    return here ? standingOf(repo, here, looks[0].look, this.lookAt) : unreadable(repo.name, repo.checkout)
  }

  /** What Git can't read of a repository. */
  problemIn({ repo, looks, unreadable }) {
    if (!looks.length) return `Git can't read ${repo.name}. Run git status in it to see why.`
    const where = new Set(unreadable.map(({ folder, place }) => this.shown(place).elsewhere ?? folder))
    return where.size ? `Git can't read ${repo.name} in ${[...where].join(', ')}.` : null
  }

  lookAt = (folder) => [...this.seen.values()].flatMap(({ looks }) => looks).find(({ look }) => look.folder === folder)?.look ?? null

  /**
   * The branches that agents and reviews named, whether they're here or not.
   * @returns {Map<string, Map<string, { since: number, commits: { id: string, base: string | null, isEarlier: boolean }[], isTask: boolean, isLeft: boolean, goesTo: string | null }>>}
   *   By the name of the repository and of the branch: since when, the commits that a review was about, whether an agent
   *   said it in a task folder, whether everybody who named it went on with another one, and the name on GitHub when that
   *   was another one. A commit with `isEarlier` is from a round before the last one about that branch. After somebody
   *   wrote it again, nothing else says what it was like.
   */
  named(now) {
    const seen = [...this.seen.values()]
    const open = new Map(seen.map((item) => {
      const here = item.looks.flatMap(({ look }) => look.branches.filter((branch) => branch.name === look.branch || isFresh(branch, now)))
      return [item.repo.name, new Set([...here.map(({ name }) => name), ...this.pullsOf(item).filter(isOpen).map(({ branch }) => branch)])]
    }))
    // One that's still open comes first, and then all of it counts.
    const newest = (items) => items
      .map((item) => ({ ...item, isOpen: item.parts.some(({ name, branch, goesTo }) => open.get(name)?.has(branch) || open.get(name)?.has(goesTo)) }))
      .filter((item) => item.isOpen || now - item.updatedAt < NAMES_ARE_FRESH_MS)
      .sort((a, b) => Number(b.isOpen) - Number(a.isOpen) || b.updatedAt - a.updatedAt)
      .slice(0, MOST_NAMED)
    // Somebody can go on with other branches while the first ones still have pull requests.
    const described = this.descriptions.map(({ repositories, earlier, ...item }) => ({ ...item, parts: [...repositories, ...earlier.flatMap((before) => before.repositories.map((part) => ({ ...part, isLeft: true })))] }))
    const reviewed = this.taskRuns.map((run) => ({ ...run, parts: this.commitsIn(run) }))
    const found = new Map(seen.map(({ repo }) => [repo.name, new Map()]))
    for (const { createdAt, task = null, parts } of [...newest(described), ...newest(reviewed)]) {
      for (const { name, branch, goesTo = null, id, base, isEarlier, isLeft = false } of parts) {
        const known = found.get(name)?.get(branch) ?? { since: createdAt, commits: [], isTask: false, isLeft: true, goesTo: null }
        found.get(name)?.set(branch, {
          since: Math.min(known.since, createdAt),
          commits: id ? [...known.commits, { id, base, isEarlier }] : known.commits,
          isTask: known.isTask || task !== null,
          isLeft: known.isLeft && isLeft,
          goesTo: known.goesTo ?? goesTo
        })
      }
    }
    return found
  }

  /** Every commit that a review was about, the ones of the last round first. For `isEarlier` and `isLeft`, see `named`. */
  commitsIn(run) {
    const found = []
    for (const { commits } of run.rounds.toReversed()) {
      const later = [...found]
      for (const commit of commits) {
        const name = repoOf(run, commit, this.repoAt, this.project)
        const same = found.filter((other) => other.name === name && other.branch === commit.branch)
        const isLeft = !same.length && later.some((other) => other.name === name)
        if (!same.some(({ id }) => id === commit.id)) found.push({ ...commit, name, isEarlier: same.length > 0, isLeft })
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

  /** Somebody can have moved a repository into a group just now, and wants to see that. */
  askOrcaAgain() {
    this.known.until = 0
  }

  /** The checkout that a path is in, or null. */
  checkoutOf = (path) => nearestIn(this.checkouts, path)

  /** The original folder of the repository that a path belongs to. */
  ownerOf = (path) => this.checkoutOf(path)?.repo.folder ?? null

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
   * Asks GitHub when there can be something new. What it said before stays when it doesn't answer. Somebody can ask again
   * before the answer is here, and the answers can come in any order.
   * @returns {Promise<boolean>} Whether there's an answer that counts.
   */
  async askGitHub({ isUrgent = false, now = Date.now() } = {}) {
    const { wanted, mark } = await this.question(this.named(now), now)
    const isMoving = [...this.pulls.repos.values()].some(({ pulls }) => pulls.some(({ state, checks }) => (state === 'open' || state === 'draft') && ['running', 'waiting'].includes(checks.state)))
    const isFresh = mark === this.pulls.question && now - this.pulls.askedAt < (isMoving ? PULLS_ARE_FRESH_WHILE_MOVING_MS : PULLS_ARE_FRESH_MS)
    if (!wanted.length || (isFresh && !isUrgent)) return false
    const turn = ++this.questions
    Object.assign(this.pulls, { question: mark, askedAt: now })
    const { repos, missing, problem } = await this.others.ask(wanted).catch(({ message }) => ({ repos: new Map(), missing: [], problem: `Couldn't read what GitHub answered. ${message}` }))
    for (const { slug, branches } of wanted) if (repos.has(slug)) Object.assign(repos.get(slug), { turn, asked: new Set(branches) })
    await this.askFurther(repos)
    await this.askLists(repos)
    const { pulls } = this
    // Another question had a full answer meanwhile, and that one is newer.
    if (turn < pulls.turn && !pulls.problem) return false
    const newest = turn > pulls.turn ? { turn, missing: problem && !repos.size ? pulls.missing : missing, problem } : pulls
    const all = new Map(pulls.repos)
    for (const [slug, repo] of repos) if (!(all.get(slug)?.turn > turn)) all.set(slug, repo)
    this.pulls = {
      ...pulls,
      ...newest,
      at: repos.size ? Math.max(now, pulls.at ?? 0) : pulls.at,
      // Something can have happened since an older answer. So that one is only good to look at, while there's no other.
      repos: new Map([...all].filter(([, repo]) => repo.turn === newest.turn || newest.problem).map(([slug, repo]) => [slug, { ...repo, isOld: repo.turn < newest.turn }]))
    }
    const inUse = new Set([...this.seen.values()].flatMap((item) => this.everyPullOf(item)).map(listOf))
    for (const key of this.lists.keys()) if (!inUse.has(key)) this.lists.delete(key)
    await this.inTurn(() => this.sum(now))
    return true
  }

  /**
   * A pull request can go into the branch of another one, see `onwardFrom`. This asks what became of those branches,
   * before anybody sees the first ones.
   */
  async askFurther(repos) {
    const before = this.pulls.repos
    for (const repo of repos.values()) repo.further = { asked: new Set(), pulls: [] }
    for (let step = 0; step < MOST_STEPS; step++) {
      const wanted = new Map()
      for (const item of this.seen.values()) {
        const counts = ({ state, isFurther }) => (isFurther ? state === 'merged' : state !== 'closed')
        const names = this.everyPullOf(item, repos).filter((pull) => counts(pull) && !isAtGoal(item.looks[0].look, pull)).map(({ into }) => into)
        for (const slug of slugsOf(item).filter((other) => repos.has(other))) {
          const { asked, further } = repos.get(slug)
          for (const name of names) if (!asked.has(name) && !further.asked.has(name)) wanted.set(slug, (wanted.get(slug) ?? new Set()).add(name))
        }
      }
      if (!wanted.size) return
      const answer = await this.others.ask([...wanted].map(([slug, names]) => ({ slug, branches: [...names] })), { withOwn: false }).catch(() => null)
      for (const [slug, names] of wanted) {
        const { pulls, further } = repos.get(slug)
        for (const name of names) further.asked.add(name)
        // Without an answer, the last one is the best guess.
        const found = answer?.repos.get(slug)?.pulls ?? (before.get(slug)?.further?.pulls ?? []).map((pull) => ({ ...pull, isOld: true }))
        for (const pull of found) if (![...pulls, ...further.pulls].some(({ number }) => number === pull.number)) further.pulls.push(pull)
      }
    }
  }

  /**
   * What a pull request adds is what the other branch doesn't have. When that isn't here as it is on GitHub, only
   * GitHub can tell, and this asks it before anybody sees the pull request. The same goes for what a merge took along
   * from another one, for what else there is next to a commit from a review, and for whether one that ended had what's
   * still on its branch here. About the same commits, the answer never changes.
   */
  async askLists(repos) {
    const wanted = new Map()
    for (const item of this.seen.values()) {
      const every = this.everyPullOf(item, repos)
      const pulls = every.filter((pull) => !pull.isFurther && pull.head && pull.baseHead)
      const isHere = await hasCommits(item.repo.folder, pulls.flatMap(({ head, baseHead }) => [head, baseHead]))
      const names = new Set(item.looks.flatMap(({ look }) => look.branches).flatMap(({ name, upstream }) => [name, upstream?.name]))
      const unclear = pulls.filter((pull) => (isHere(pull.head) ? !isHere(pull.baseHead) : this.reviewed.has(pull.head) || (!isOpen(pull) && names.has(pull.branch))))
      const takers = every.filter((pull) => pull.state === 'merged' && !isAtGoal(item.looks[0].look, pull)).flatMap((pull) => takersOf(pull, every))
      for (const pull of [...unclear, ...takers]) if (!this.lists.has(listOf(pull))) wanted.set(listOf(pull), pull)
    }
    const some = [...wanted].sort(([, a], [, b]) => Number(isOpen(b)) - Number(isOpen(a)) || b.updatedAt - a.updatedAt).slice(0, MOST_LISTS)
    // Without an answer, it stays open what's new.
    const lists = some.length ? await this.others.askCommits(some.map(([, pull]) => pull)).catch(() => []) : []
    some.forEach(([key], index) => lists[index] && this.lists.set(key, lists[index]))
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

  /** The pull requests that can be about some work here. */
  pullsOf = (item, answers) => this.everyPullOf(item, answers).filter(({ isFurther }) => !isFurther)

  /**
   * The pull requests of a repository, with the names of the remotes here that each one comes from and goes to. The ones
   * with `isFurther` are only here because another one goes into their branch.
   *
   * Somebody else's copy of the repository can have a branch with the same name. What comes from a place that isn't a
   * remote here only counts when it's the person's own, or when somebody reviewed it here.
   */
  everyPullOf({ looks }, answers = this.pulls.repos) {
    // GitHub still knows a repository under its old name, so two remotes can be the same one.
    const nameOf = (url) => (answers.get(gitHubRepo(url))?.name ?? gitHubRepo(url))?.toLowerCase()
    const remotes = looks[0]?.look.remotes ?? []
    const repos = new Map()
    for (const { name, url } of remotes) {
      const answer = answers.get(gitHubRepo(url))
      if (answer) repos.set(nameOf(url), { ...answer, remotes: [...(repos.get(nameOf(url))?.remotes ?? []), name] })
    }
    // Some people read from the original and push to their own copy with the same remote. And for a pull request from a
    // stranger's copy, GitHub's command line gives the branch an address instead of a remote.
    const addresses = looks.flatMap(({ look }) => look.branches.flatMap(({ upstream, pushRemote }) => [upstream?.remote, pushRemote])).filter((remote) => remote && gitHubRepo(remote))
    const sources = [...remotes.map(({ name, pushUrl }) => ({ name, repo: nameOf(pushUrl) })), ...addresses.map((address) => ({ name: address, repo: nameOf(address) }))]
    return [...repos.values()]
      .flatMap(({ name, mainBranch, pulls, further, remotes: toRemotes, isOld = false }) => [...pulls, ...(further?.pulls ?? []).map((pull) => ({ ...pull, isFurther: true }))]
        .map((pull) => ({ ...pull, repo: name, isOld: isOld || Boolean(pull.isOld), isIntoMain: pull.into === mainBranch, toRemotes, fromRemotes: sources.filter(({ repo }) => repo && repo === pull.from?.toLowerCase()).map((source) => source.name) })))
      .map((pull) => ({ ...pull, commits: this.lists.get(listOf(pull)) ?? null }))
      .filter(({ fromRemotes, isOwn, head, commits }) => fromRemotes.length || isOwn || [head, ...(commits ?? [])].some((id) => this.reviewed.has(id)))
  }
}

/** The folders that a project is about. In a group, that's each of its repositories, and not whatever is around them. */
const homesOf = ({ folder, here, isGroup, repos }) => (isGroup ? [...repos.map((repo) => repo.folder), here] : [folder, here])

/** What a list of commits is about. For one that ended, GitHub keeps the list that it had then. */
const listOf = (pull) => [pull.repo, pull.number, isOpen(pull), pull.baseHead, pull.head].join(' ')

/**
 * The looks from before, when every branch and worktree is still where it was and nobody fetched anything. Otherwise
 * null. This reads files and starts nothing. What it read replaces the rest: Git can have put its branches in another file.
 */
async function withSameBranches({ repo, looks }) {
  const now = await Promise.all(looks.map(({ look }) => readRepository(look.folder, repo)))
  const mark = (look) => look && JSON.stringify([look.branch, look.head, look.busy, look.mainBranch, look.fetchedAt, look.remotes, look.branches.map(({ name, head, upstream }) => [name, head, upstream]), look.worktrees])
  const isSame = looks.length > 0 && !looks.some(({ look }) => isMoved(look)) && now.every((look, index) => look && mark(look) === mark(looks[index].look))
  return isSame ? looks.map(({ look, place }, index) => ({ place, look: { ...look, ...now[index] } })) : null
}
