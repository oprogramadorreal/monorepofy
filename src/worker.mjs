// The other half of the panel and of the review page, which Orca runs in Node. Orca stops it when it's
// idle and starts it again when somebody asks for something, so nothing important is only in here.
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { bringPull, CHANGED, fetchOne, pullOne, startJob, switchOne } from './actions.mjs'
import { runsFolder } from './collab.mjs'
import { changesFolder } from './descriptions.mjs'
import { filesIn, identityOf, isMoved } from './disk.mjs'
import { branchesIn } from './git.mjs'
import { sayAbout } from './groups.mjs'
import { homeFolder, installServer } from './home.mjs'
import { Inbox } from './inbox.mjs'
import * as realOrca from './orca.mjs'
import { isInside, isSame, wayTo } from './paths.mjs'
import { Problem } from './problem.mjs'
import { isForMe, requestView } from './requests.mjs'
import { findFile, outlineOf, patchFor } from './review.mjs'
import { reviewPromptFor } from './reviewing.mjs'
import { branchRows, jobView, NO_SUMMARY, objectionTo, questionFor, repositoriesOf } from './rows.mjs'
import { Session } from './session.mjs'
import { broughtBy, promptFor } from './summary.mjs'
import { readTab, writeTab } from './tab.mjs'
import { findChange, viewOf } from './view.mjs'
import { contentOf, setViewed, stateOf } from './viewed.mjs'
import { canWatch, watchFolders } from './watch.mjs'
import { inPlace, placeFor, placesIn } from './where.mjs'

/** More projects than this at a time only happen to people who are looking for something. */
const MOST_SESSIONS = 4
/**
 * How soon an open panel or page asks again. That keeps the pull requests fresh and this worker running,
 * and Linux needs it for everything.
 */
const LOOK_AGAIN_MS = canWatch ? 30_000 : 5_000
/** How long to show that something worked. After that, only what somebody has to do something about, or what they can have summed up. */
const GOOD_NEWS_MS = 60_000
/** Orca takes 200 messages from a plugin in 10 seconds. */
const TELL_AGAIN_MS = 250
/** Which workspaces have which repositories seldom changes, and finding out reads many files. */
const PLACES_ARE_FRESH_MS = 60_000
/** What Orca says about a workspace while its agents do something, or wait for an answer before they go on. */
const AT_WORK = ['working', 'permission']

/** Ends what the last start of the worker left running. */
let stop = () => {}

/**
 * `cli` is Orca's command line, and `orca` is what Orca gives a plugin.
 * @returns {import('orca/worker').Activate}
 */
export const workerWith = (cli, others = {}) => (orca) => {
  /** One for each project that somebody looked at, the newest first. */
  const sessions = []
  /** What each of them looked like when somebody last heard about it, by the folder it was seen from. */
  const marks = new WeakMap()
  /**
   * The last thing that somebody started in each workspace, by its ID, see `startJob`. The workspaces of a group have the
   * same repositories, so there it's one for all of them.
   */
  const jobs = new Map()
  /** The group that a workspace is in, by its ID, as somebody saw it last. */
  const groups = new Map()
  const jobKeyOf = (workspaceId) => groups.get(workspaceId) ?? workspaceId

  stop()
  const watcher = watchFolders((paths) => {
    for (const session of sessions) {
      if (!paths) session.touchAll()
      const isMine = !paths || paths.map((path) => session.touch(path) || isInside(path, homeFolder()) || isInside(path, runsFolder())).includes(true)
      if (isMine) void refresh(session)
    }
  })
  const showNews = async (news) => {
    const answer = await orca.host.call('notifications.show', news)
    if (answer?.delivered === false) orca.log('Orca showed no notification, because they are off in its settings.')
  }
  const inbox = new Inbox({ tell: showNews, changed: () => (countInStatusBar(), tellEverybody()), ask: others.askRequests })
  stop = () => {
    watcher.close()
    inbox.stop()
  }

  /** Watches every project that somebody looked at, and what agents write down about the work. */
  function follow(session, folders = session.folders()) {
    if (!canWatch) return
    const others = sessions.filter((item) => item !== session && item.project).flatMap((item) => item.folders())
    const added = watcher.set([...others, ...folders, changesFolder(), runsFolder()].filter((folder) => existsSync(folder)))
    // Something can have happened there between the look and now.
    const isNew = session.found && added.filter((folder) => folders.includes(folder))
    if (isNew?.length) for (const repo of session.reposIn(isNew)) session.touch(repo)
    if (isNew?.length) setTimeout(() => void refresh(session), 1000).unref()
  }

  /** Looks at the project of a folder. Somebody else can look at the same one from another folder. */
  async function lookFrom(folder, { isRefresh = false, isSure = false } = {}) {
    let session = sessions.find((item) => isSame(item.opened, folder) || item.hasPlace(folder))
    if (!session) {
      session = new Session(folder, { projects: cli.projectsInOrca, ...others })
      sessions.unshift(session)
      sessions.splice(MOST_SESSIONS)
      // Before the first look, so nothing gets lost in between.
      follow(session, await session.findFolders())
    }
    if (isRefresh) {
      session.touchAll()
      session.askOrcaAgain()
    }
    const found = await session.look({ from: folder, isWatched: canWatch, isSure })
    tell(session, found)
    follow(session)
    return { session, found }
  }

  /** A folder as somebody saw it last. What they press is about that. */
  const seenFrom = async (folder) => sessions.map((session) => session.seenFrom(folder)).find(Boolean) ?? (await lookFrom(folder)).session.seenFrom(folder)

  async function refresh(session) {
    try {
      tell(session, await session.look({ isWatched: canWatch }))
      follow(session)
    } catch (error) {
      orca.log(`Couldn't look at ${session.opened}: ${error.message}`)
    }
    void askGitHub(session)
  }

  async function askGitHub(session, isUrgent = false) {
    if (await session.askGitHub({ isUrgent })) tell(session, session.found)
  }

  /**
   * Tells the panel and the page when there's something new to see. Whoever asked and found it knows
   * already, but the other one doesn't. The same work looks different from another folder, and that's no news:
   * the two would never stop telling each other.
   */
  function tell(session, found) {
    const told = marks.get(session) ?? new Map()
    const before = told.get(found.project.here)
    const mark = markOf(found)
    marks.set(session, told.set(found.project.here, mark))
    if (before !== undefined && before !== mark) tellEverybody()
  }

  const tellEverybody = () => orca.panels.post('changed', null)

  // ---- Orca's workspaces -----------------------------------------------------------------------

  /** Orca keeps some IDs from panels, because there's a path in them. Then it's the workspace in front. */
  async function workspaces(workspaceId, options = {}) {
    const { workspaces: all } = await orca.host.call('workspace.list', options)
    const id = workspaceId ?? (await orca.host.call('workspace.readContext'))?.workspaceId
    return { all: all.filter(isLocal), front: all.find((item) => item.id === id) ?? null }
  }

  async function localWorkspace(workspaceId, options) {
    const { all, front } = await workspaces(workspaceId, options)
    if (!front) throw new Problem('This workspace is no longer open in Orca.')
    if (!isLocal(front)) throw new Problem('This only works with projects on this computer.')
    return { all, front }
  }

  const namesOf = (all) => ({ get: (root) => all.find(({ path }) => isSame(path, root))?.name })

  // ---- The panel -------------------------------------------------------------------------------

  orca.commands.register('open', () => cli.openPanel())

  orca.panels.handle('look', async ({ workspaceId, open, isRefresh }) => {
    const { all, front } = await workspaces(workspaceId)
    void inbox.look({ isUrgent: isRefresh })
    if (isRefresh) going = going.filter(({ doing }) => doing)
    const [seen, reviews] = await Promise.all([lookAtWorkspace(all, front, { open, isRefresh }), reviewsFrom({ all, front }, isRefresh)])
    const answer = { ...seen, againInMs: LOOK_AGAIN_MS, reviews, isForReviews }
    isForReviews = false
    return answer
  })

  async function lookAtWorkspace(all, front, { open, isRefresh }) {
    if (!front) return { workspace: null, view: null, job: null }
    const workspace = { id: front.id, name: front.name, isOnThisComputer: isLocal(front) }
    if (!workspace.isOnThisComputer) return { workspace, view: null, job: null }
    const { session, found } = await lookFrom(front.path, { isRefresh })
    remember(front, found)
    // GitHub takes a second or two. What's here is worth seeing before that.
    void askGitHub(session, isRefresh)
    const names = namesOf(all)
    return { workspace, view: { ...viewOf(found, { open, names, seen: stateOf }), repositories: repositoriesOf(found, { names }) }, job: jobIn(front, session) }
  }

  function remember({ id }, { project }) {
    if (project.isGroup) groups.set(id, project.id)
    else groups.delete(id)
  }

  /** Whether the repositories of a group belong together is up to the person. From then on, agents that start know it too. */
  orca.panels.handle('group', async ({ workspaceId, id, mark, isTogether }) => {
    const { front } = await localWorkspace(workspaceId)
    const { session, found } = await lookFrom(front.path, { isSure: 'any' })
    const { group } = found.project
    if (group?.id !== id || group.mark !== mark) {
      tellEverybody()
      throw new Problem('Other repositories are in this group now. Look at them, and press again.')
    }
    if (jobs.get(id)?.isRunning) throw new Problem("Something is still going on in these repositories. Wait until it's done.")
    await sayAbout(id, isTogether)
    places.until = 0
    remember(front, await session.look({ from: front.path }))
    tellEverybody()
    return null
  })

  orca.panels.handle('openReview', async ({ workspaceId, id, parts, view, part, path }) => {
    const { front } = await localWorkspace(workspaceId)
    const file = await writeTab(await seenFrom(front.path), { id, parts, view, part, path })
    await orca.host.call('editor.open', { workspaceId: front.id, path: wayTo(file, front.path) })
    return null
  })

  orca.panels.handle('openWorkspace', async ({ root }) => {
    await openWorkspace(root)
    return null
  })

  /** Orca's own place for commits, pushes and pull requests. */
  orca.panels.handle('openSourceControl', async ({ workspaceId, root }) => {
    const { front } = await localWorkspace(workspaceId)
    if (root && !isSame(root, front.path)) await openWorkspace(root)
    await orca.host.call('commands.run', { action: 'sidebar.sourceControl.toggle' })
    return null
  })

  async function openWorkspace(root) {
    const { all } = await workspaces()
    const found = all.find(({ path }) => isSame(path, root))
    if (!found) throw new Problem("Orca doesn't have this folder as a workspace.")
    await orca.host.call('workspace.open', { workspaceId: found.id })
  }

  // ---- Fetching, pulling and other branches ----------------------------------------------------

  /** Whether everything that a pull brought is still in the group. An agent has nothing to look for in a repository that isn't. */
  const isAllIn = (session, { results }) => broughtBy(results).every(({ folder }) => typeof session.repoAt(folder) === 'string')

  /**
   * What became of the last thing that somebody started in a workspace, as long as that's worth knowing. A workspace can
   * get another folder, and then it isn't about what's in there now. While it's going on, somebody has to be able to stop it.
   */
  function jobIn({ id, path }, session = null) {
    const job = jobs.get(jobKeyOf(id))
    // In a group, somebody can see it from another repository than the one where it started.
    if (!job || (!job.isRunning && isMoved({ folder: groups.has(id) ? job.folder : path, identity: job.identity }))) return null
    const shown = jobView(job)
    if (session && groups.has(id) && !isAllIn(session, job)) shown.summary = null
    return !job.isRunning && !shown.summary && ['success', 'neutral'].includes(shown.tone) && Date.now() - job.endedAt > GOOD_NEWS_MS ? null : shown
  }

  /**
   * Says for a folder whether an agent is at work in it, or in one around it. Orca can leave out what it doesn't know. `busy`
   * is every folder where one is at work.
   */
  async function agentsNow() {
    const { workspaces: all, statusTruncated } = await orca.host.call('workspace.list', { includeStatus: true })
    const busy = all.filter((item) => isLocal(item) && (item.status ? AT_WORK.includes(item.status.state) : statusTruncated)).map(({ path }) => path)
    return { busy, agentsAt: (folder) => (busy.some((path) => isInside(path, folder)) ? 'in' : busy.some((path) => isInside(folder, path)) ? 'around' : null) }
  }

  orca.panels.handle('act', async ({ workspaceId, action, isOne, sure, repos }) => {
    const { all, front } = await localWorkspace(workspaceId)
    const identity = identityOf(front.path)
    const { session, found } = await lookFrom(front.path, { isSure: true })
    remember(front, found)
    const { agentsAt, busy } = await agentsNow()
    // Somebody can press twice.
    if (jobs.get(jobKeyOf(front.id))?.isRunning) return { job: jobIn(front), question: null }
    // Another repository can have this name by now.
    const items = repos.map((item) => ({ to: null, ...item, standing: found.standings.find(({ repo, folder }) => repo === item.repo && isSame(folder, item.folder)) }))
    const isAsSeen = ({ mark, standing }) => mark === standing?.mark
    // The plan for many of them says what they're on, so it can be newer than what somebody saw before that.
    const isPlan = action === 'switch' && !isOne && !sure.includes('plan')
    const known = items.filter((item) => item.standing && (isPlan || isAsSeen(item)))
    // An agent in one repository of a group can be at work in the others from there.
    const nearbyOf = (folders) => (found.project.isGroup ? [...new Set(session.reposIn(folders).map(session.repoAt))].filter(Boolean) : [])
    const nearby = nearbyOf(busy)
    const question = known.length ? questionFor({ action, isOne, sure }, known, { isTask: found.project.isTask, agentsAt, nearby }) : null
    if (question) return { job: null, question }

    const repoOf = (name) => found.project.repos.find((repo) => repo.name === name)
    // Until it's the turn of a repository, somebody can start an agent in it.
    const objection = ({ standing }) => async () => {
      const now = await agentsNow().catch(() => null)
      return now ? objectionTo({ action, isOne, sure }, now.agentsAt(standing.folder), nearbyOf(now.busy)) : "Orca doesn't say whether an agent is at work in it. Try again in a moment."
    }
    const doing = {
      fetch: ({ standing }) => fetchOne(standing),
      pull: (item) => pullOne(repoOf(item.repo), item.standing, { isOne, objection: objection(item) }),
      switch: ({ to, remote, ...item }) => switchOne(repoOf(item.repo), item.standing, { to, remote, isSure: sure.includes('files'), objection: objection(item) })
    }[action]
    const isFine = (item) => item.standing && (action === 'fetch' || isAsSeen(item))
    // All workspaces of a group show what became of it, and they can have other folders of the same repository.
    const labelOf = (repo) => (repo?.isWorktree ? `${repo.name} in ${namesOf(all).get(repo.checkout) ?? repo.checkout}` : undefined)
    const work = items.map((item) => ({ repo: item.repo, label: labelOf(repoOf(item.repo)), folder: item.standing?.folder, branch: item.standing?.branch, gitFolder: item.standing?.gitFolder ?? item.repo, work: async () => (isFine(item) ? doing(item) : CHANGED) }))
    const group = found.project.isGroup ? found.project.id : null
    const tell = often(TELL_AGAIN_MS, (job) => orca.panels.post('progress', { workspaceId: front.id, group, job: jobView(job) }))
    const job = startJob(action, work, tell, async () => {
      for (const { folder } of found.standings) session.touch(folder)
      await refresh(session)
    })
    Object.assign(job, { folder: front.path, identity })
    jobs.set(jobKeyOf(front.id), job)
    return { job: jobView(job), question: null }
  })

  orca.panels.handle('stop', ({ workspaceId }) => {
    jobs.get(jobKeyOf(workspaceId))?.stop()
    return null
  })

  orca.panels.handle('forget', ({ workspaceId }) => {
    if (!jobs.get(jobKeyOf(workspaceId))?.isRunning) jobs.delete(jobKeyOf(workspaceId))
    return null
  })

  /** An agent reads everything that this pull brought. The commits are from the pull itself, so what happened since then doesn't matter. */
  orca.panels.handle('summarize', async ({ workspaceId, at }) => {
    const { front } = await localWorkspace(workspaceId)
    // Somebody can have changed the group since the pull.
    const now = groups.has(front.id) ? await lookFrom(front.path, { isSure: true }) : null
    if (now) remember(front, now.found)
    const job = jobs.get(jobKeyOf(front.id))
    if (job?.at !== at || !jobIn(front, now?.session)?.summary) throw new Problem("Nobody knows this pull anymore. Something else was started since then, the workspace has another folder now, or Orca started the plugin again.")
    // Somebody can press twice.
    if (job.summary?.state === 'opening') return jobView(job)
    const before = job.summary ?? NO_SUMMARY
    job.summary = { state: 'opening', problem: '' }
    try {
      const brought = broughtBy(job.results)
      if (brought.some(isMoved)) throw new Problem("Somebody moved or replaced a repository since this pull, so an agent can't read what came in.")
      const { isAsked } = await cli.openAgent({ folder: front.path, prompt: promptFor(brought, front.path) })
      job.summary = { state: 'open', problem: isAsked ? '' : "The agent is open, but Orca can't say whether it knows what to do. Look at its tab." }
    } catch ({ message }) {
      job.summary = { ...before, problem: message }
    }
    return jobView(job)
  })

  orca.panels.handle('branches', async ({ workspaceId, repo }) => {
    const { all, front } = await localWorkspace(workspaceId)
    const { found } = await lookFrom(front.path)
    const standing = found.standings.find((item) => item.repo === repo)
    const branches = standing && !standing.isUnreadable ? await branchesIn(standing.folder, standing.remotes) : null
    if (!branches) throw new Problem(`Git can't say which branches ${repo} has.`)
    return branchRows(branches, standing, all, found.project.isGroup ? found.project.repos.find(({ name }) => name === repo).folder : null)
  })

  // ---- What waits for the person's review ------------------------------------------------------

  /** Somebody pressed the number in the status bar, and the panel doesn't know that yet. */
  let isForReviews = false
  /** The places from `placesIn`, and for which workspace in front that was. */
  let places = { until: 0, front: null, found: null }
  /**
   * What's going on with the reviews that are about to start, and why the last one didn't. It's by pull request, because a
   * change can get more of them in the meantime.
   */
  let going = []
  /** Two that started apart can be in one change by now. What's still going on counts more than why another one didn't work. */
  const goingWith = (keys) => {
    const found = going.filter((item) => item.keys.some((key) => keys.includes(key)))
    return found.find(({ doing }) => doing) ?? found[0]
  }

  orca.commands.register('reviews', async () => {
    isForReviews = true
    const isOpen = await cli.openPanel()
    tellEverybody()
    if (!isOpen) throw new Problem("Orca can't show the panel right now. Open a workspace, and it's on the right.")
  })

  /** The number of changes that wait. What a whole team was asked isn't in it, and without any, there's nothing to see. */
  function countInStatusBar() {
    const count = inbox.changes().filter(isForMe).length
    const update = count ? { visible: true, text: `${count} to review`, tone: 'accent', tooltip: `${count === 1 ? 'One change waits' : `${count} changes wait`} for your review` } : { visible: false }
    orca.host.call('statusBar.update', { id: 'reviews', ...update }).catch((error) => orca.log(`Couldn't change the status bar: ${error.message}`))
  }

  async function placesFrom({ all, front }, isRefresh = false) {
    const here = front && isLocal(front) ? front : null
    if (isRefresh || Date.now() > places.until || places.front !== (here?.path ?? null)) {
      const found = cli.projectsInOrca().then((projects) => placesIn(all, here, projects ?? []))
      places = { until: Date.now() + PLACES_ARE_FRESH_MS, front: here?.path ?? null, found }
      found.catch(() => (places.until = 0))
    }
    return places.found
  }

  async function reviewsFrom(where, isRefresh) {
    const { login, at, problem, more, pulls } = inbox
    const waiting = inbox.changes()
    const found = waiting.length ? await placesFrom(where, isRefresh).catch(() => []) : []
    const started = inbox.started()
    const changes = waiting.map((change) => {
      const place = placeFor(change, found)
      return requestView(inPlace(change, place), { place, started, going: goingWith(change.pulls.map(({ key }) => key)) })
    })
    return { login, at, problem, more, isKnown: pulls !== null, count: waiting.filter(isForMe).length, changes }
  }

  orca.panels.handle('agents', () => cli.agentsInOrca())
  orca.panels.handle('efforts', ({ agent }) => cli.effortsOf(agent))

  /**
   * An agent reviews one change. What it reads are the newest commits right now, which can be newer than what the panel
   * showed, and it only starts when all of them are here. That can take minutes, so the answer doesn't wait for it.
   */
  orca.panels.handle('startReview', async ({ workspaceId, keys, shown, place, agent, effort }) => {
    const where = await workspaces(workspaceId)
    // Somebody can press twice.
    if (!goingWith(keys)?.doing) void begin(where, { keys, shown, place, agent, effort })
    return reviewsFrom(where)
  })

  async function begin(where, wanted) {
    const mine = { keys: wanted.keys, doing: 'Getting the newest commits', problem: '' }
    const others = () => going.filter((item) => item !== mine)
    going = [mine, ...others().filter(({ keys }) => !keys.some((key) => mine.keys.includes(key)))]
    try {
      mine.problem = await startReview(where, { ...wanted, onOpen: () => ((mine.doing = 'Opening the agent'), tellEverybody()) })
    } catch ({ message }) {
      mine.problem = message
    }
    mine.doing = ''
    if (!mine.problem) going = others()
    tellEverybody()
  }

  async function startReview(where, { keys, shown, place: wantedPlace, agent, effort, onOpen }) {
    const heard = (wanted) => inbox.heard(inbox.changes().flatMap(({ pulls }) => pulls).filter(({ key }) => wanted.includes(key)))
    // Whoever presses knows about what the card showed, so the next look has nothing to say about it. What comes in with that
    // look is still news.
    await heard(shown)
    await inbox.lookAgain()
    if (inbox.problem) throw new Problem(`${inbox.problem} So nobody knows whether these are still the newest commits. Try again.`)
    const { login } = inbox
    const change = inbox.changes().find(({ pulls }) => keys.length > 0 && keys.every((wanted) => pulls.some(({ key }) => key === wanted)))
    if (!change) throw new Problem("Some of this doesn't wait for your review anymore. Look at what's left, and press again.")
    // Somebody can have asked again for one of these in the meantime.
    await heard(keys)
    const place = (await placesFrom(where, true)).find(({ id }) => id === wantedPlace)
    if (!place) throw new Problem("The project that the agent would open in isn't there anymore. Look at where it opens now, and press again.")
    const { pulls } = inPlace({ pulls: change.pulls.filter(({ key }) => keys.includes(key)) }, place)
    const away = pulls.filter(({ here }) => !here)
    if (away.length) throw new Problem(`${away.map(({ repo }) => repo).join(', ')} isn't in ${place.isGroup ? 'this group' : place.name}. Leave it out, or ${place.isGroup ? "move it into the group in Orca's sidebar" : "add it in Orca's project settings"}.`)
    const brought = await Promise.all(pulls.map(async (pull) => ({ pull, result: await bringPull(pull.here, pull) })))
    const failed = brought.filter(({ result }) => result.state !== 'done')
    if (failed.length) throw new Problem(`${failed.map(({ pull: { here, number }, result }) => `${here.name} #${number}: ${result.text}`).join(' ')} Nothing was started.`)
    const ready = brought.map(({ pull, result: { start } }) => ({ ...pull, start }))
    const prompt = reviewPromptFor({ ...change, pulls: ready }, place.folder)
    onOpen()
    const { isAsked, name } = await cli.openAgent({ folder: place.folder, prompt, agent, effort })
    await inbox.remember(login, ready, name)
    return isAsked ? '' : `${name} is open, but Orca can't say whether it knows what to do. Look at its tab.`
  }

  // ---- The review page -------------------------------------------------------------------------

  /** What a page is about. Its file can come from anywhere, so the folder in it has to be one of Orca's workspaces. */
  async function changeOf(text, isNew = false) {
    const tab = readTab(text)
    if (!tab) throw new Problem("This file doesn't say what to review. Open a change from the Monorepofy panel instead.")
    const { all } = await workspaces()
    const workspace = all.find(({ path }) => isSame(path, tab.workspace))
    if (!workspace) throw new Problem('The workspace of this review is no longer open in Orca.')
    const known = !isNew && sessions.find((item) => item.found && item.hasPlace(workspace.path))
    const { session, found } = known ? { session: known, found: known.found } : await lookFrom(workspace.path)
    const change = findChange(found, tab)
    if (!change) throw new Problem("There's nothing left to review here. Somebody deleted or committed this work, or it's in another change now.")
    return { change, session, tab, names: namesOf(all) }
  }

  orca.panels.handle('review.load', async ({ text, view }) => {
    const { change, session, tab, names } = await changeOf(text, true)
    void askGitHub(session)
    const outline = await outlineOf(change, { view, session, names, seen: stateOf, wanted: tab })
    return { ...outline, shown: { part: tab.part, path: tab.path, at: tab.at }, againInMs: LOOK_AGAIN_MS }
  })

  orca.panels.handle('review.patch', async ({ text, ...asked }) => {
    const { change, session } = await changeOf(text)
    return patchFor(change, asked, session)
  })

  /** Opens the file itself, next to the review when it's in the same workspace. */
  orca.panels.handle('review.open', async ({ text, ...asked }) => {
    const { change, session, tab } = await changeOf(text)
    const { part, file } = await findFile(change, asked, session)
    const path = part.isCheckedOut && filesIn(part).stat(file.path) ? join(part.folder, file.path) : null
    if (!path) throw new Problem("This file isn't on this computer the way the change has it.")
    const { all } = await workspaces()
    const holders = all.filter((item) => isInside(path, item.path)).sort((a, b) => b.path.length - a.path.length)
    const workspace = holders.find((item) => isSame(item.path, tab.workspace)) ?? holders[0]
    if (!workspace) throw new Problem("Orca can't open this file. It isn't in one of its workspaces.")
    if (!isSame(workspace.path, tab.workspace)) await orca.host.call('workspace.open', { workspaceId: workspace.id })
    await orca.host.call('editor.open', { workspaceId: workspace.id, path: wayTo(path, workspace.path) })
    return null
  })

  orca.panels.handle('review.mark', async ({ text, isViewed, mark, ...asked }) => {
    const { change, session } = await changeOf(text)
    const { part, file } = await findFile(change, asked, session)
    if (isViewed && mark !== undefined && mark !== contentOf(file)) throw new Problem('This file changed since you looked at it.')
    await setViewed(part, [file], isViewed, asked.view)
    tellEverybody()
    return null
  })

  /**
   * The agents' server has to be there before an agent asks for it, and that's when a tab opens. Another copy
   * of the plugin can have run in between, like one that somebody tests, and then the file names that one.
   */
  const offerServer = () => installServer().catch((error) => orca.log(`Couldn't write the file for the agents' server: ${error.message}`))
  orca.events.on('workspace.changed', offerServer)
  void offerServer()
  // Until GitHub answers, nobody knows of anything.
  countInStatusBar()
  inbox.start()
}

export default workerWith(realOrca)

export const deactivate = () => stop()

/** Calls it right away, and then not again before this time is over. After that comes the last of what happened in between. */
function often(ms, call) {
  let timer = null
  let next = null
  return function now(...about) {
    if (timer) return void (next = about)
    call(...about)
    timer = setTimeout(() => {
      const later = next
      timer = next = null
      if (later) now(...later)
    }, ms)
  }
}

const isLocal = ({ hostId, path }) => (hostId ?? 'local') === 'local' && !/^[\\/]{2}wsl/i.test(path)

/** Changes when there's something new to see. The time of the look itself isn't. */
const markOf = (found) => JSON.stringify({ ...found, at: 0, github: { ...found.github, at: 0 }, visibility: [...found.visibility] })
