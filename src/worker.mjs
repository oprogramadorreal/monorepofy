// The other half of the panel and of the review page, which Orca runs in Node. Orca stops it when it's
// idle and starts it again when somebody asks for something, so nothing important is only in here.
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { runsFolder } from './collab.mjs'
import { changesFolder } from './descriptions.mjs'
import { homeFolder, installServer } from './home.mjs'
import * as realOrca from './orca.mjs'
import { isInside, isSame, wayTo } from './paths.mjs'
import { Problem } from './problem.mjs'
import { findFile, outlineOf, patchFor } from './review.mjs'
import { Session } from './session.mjs'
import { cleanTabs, readTab, writeTab } from './tab.mjs'
import { findChange, viewOf } from './view.mjs'
import { setViewed, stateOf } from './viewed.mjs'
import { canWatch, watchFolders } from './watch.mjs'

/** More projects than this at a time only happen to people who are looking for something. */
const MOST_SESSIONS = 4
/**
 * How soon an open panel or page asks again. That keeps the pull requests fresh and this worker running,
 * and Linux needs it for everything.
 */
const LOOK_AGAIN_MS = canWatch ? 30_000 : 5_000

/** Ends what the last start of the worker left running. */
let stop = () => {}

/**
 * `cli` is Orca's command line, and `orca` is what Orca gives a plugin.
 * @returns {import('orca/worker').Activate}
 */
export const workerWith = (cli, others = {}) => (orca) => {
  /** One for each project that somebody looked at, the newest first. */
  const sessions = []

  stop()
  const watcher = watchFolders((paths) => {
    for (const session of sessions) {
      if (!paths) session.touchAll()
      const isMine = !paths || paths.map((path) => session.touch(path) || isInside(path, homeFolder()) || isInside(path, runsFolder())).includes(true)
      if (isMine) void refresh(session)
    }
  })
  stop = () => watcher.close()

  /** Watches every project that somebody looked at, and what agents write down about the work. */
  function follow(session, places = session.places()) {
    if (!canWatch) return
    const others = sessions.filter((item) => item !== session && item.project).flatMap((item) => item.places())
    const added = watcher.set([...new Set([...others, ...places, changesFolder(), runsFolder()])].filter((folder) => existsSync(folder)))
    // Something can have happened there between the look and now.
    const isNew = session.found && added.filter((folder) => places.includes(folder))
    if (isNew?.length) for (const repo of session.reposIn(isNew)) session.touch(repo)
    if (isNew?.length) setTimeout(() => void refresh(session), 1000).unref()
  }

  /** The session for a folder, up to date. */
  async function sessionFor(folder, { isRefresh = false } = {}) {
    let session = sessions.find((item) => isSame(item.opened, folder) || item.hasPlace(folder))
    if (!session) {
      session = new Session(folder, { projects: cli.multiRepoProjects, ...others })
      sessions.unshift(session)
      sessions.splice(MOST_SESSIONS)
      // Before the first look, so nothing gets lost in between.
      follow(session, await session.findPlaces())
    }
    session.opened = folder
    if (isRefresh) session.touchAll()
    await session.look({ isWatched: canWatch })
    tell(session)
    follow(session)
    return session
  }

  async function refresh(session) {
    try {
      await session.look({ isWatched: canWatch })
      tell(session)
      follow(session)
    } catch (error) {
      orca.log(`Couldn't look at ${session.opened}: ${error.message}`)
    }
    void askGitHub(session)
  }

  async function askGitHub(session, isUrgent = false) {
    if (await session.askGitHub({ isUrgent })) tell(session)
  }

  /**
   * Tells the panel and the page when there's something new to see. Whoever asked and found it knows
   * already, but the other one doesn't.
   */
  function tell(session) {
    const mark = markOf(session.found)
    const isNews = session.told !== undefined && session.told !== mark
    session.told = mark
    if (isNews) tellEverybody()
  }

  const tellEverybody = () => orca.panels.post('changed', null)

  // ---- Orca's workspaces -----------------------------------------------------------------------

  /** Orca keeps some IDs from panels, because there's a path in them. Then it's the workspace in front. */
  async function workspaces(workspaceId) {
    const { workspaces: all } = await orca.host.call('workspace.list')
    const id = workspaceId ?? (await orca.host.call('workspace.readContext'))?.workspaceId
    return { all: all.filter(isLocal), front: all.find((item) => item.id === id) ?? null }
  }

  async function localWorkspace(workspaceId) {
    const { all, front } = await workspaces(workspaceId)
    if (!front) throw new Problem('This workspace is no longer open in Orca.')
    if (!isLocal(front)) throw new Problem('This only works with projects on this computer.')
    return { all, front }
  }

  const namesOf = (all) => ({ get: (root) => all.find(({ path }) => isSame(path, root))?.name })

  // ---- The panel -------------------------------------------------------------------------------

  orca.commands.register('open', () => cli.openPanel())

  orca.panels.handle('look', async ({ workspaceId, open, isRefresh }) => {
    await cleanTabs()
    const { all, front } = await workspaces(workspaceId)
    if (!front) return { workspace: null, view: null, againInMs: LOOK_AGAIN_MS }
    const workspace = { id: front.id, name: front.name, isOnThisComputer: isLocal(front) }
    if (!workspace.isOnThisComputer) return { workspace, view: null, againInMs: LOOK_AGAIN_MS }
    const session = await sessionFor(front.path, { isRefresh })
    // GitHub takes a second or two. What's here is worth seeing before that.
    void askGitHub(session, isRefresh)
    return { workspace, view: viewOf(session.found, { open, names: namesOf(all), seen: stateOf }), againInMs: LOOK_AGAIN_MS }
  })

  orca.panels.handle('openReview', async ({ workspaceId, id, parts, part, path }) => {
    const { front } = await localWorkspace(workspaceId)
    const file = await writeTab(front.path, { id, parts, part, path })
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

  // ---- The review page -------------------------------------------------------------------------

  /** What a page is about. Its file can come from anywhere, so the folder in it has to be one of Orca's workspaces. */
  async function changeOf(text, isNew = false) {
    const tab = readTab(text)
    if (!tab) throw new Problem("This file doesn't say what to review. Open a change from the Monorepofy panel instead.")
    const { all } = await workspaces()
    const workspace = all.find(({ path }) => isSame(path, tab.workspace))
    if (!workspace) throw new Problem('The workspace of this review is no longer open in Orca.')
    const known = sessions.find((item) => item.found && item.hasPlace(workspace.path))
    const session = known && !isNew ? known : await sessionFor(workspace.path)
    const change = findChange(session.found, tab)
    if (!change) throw new Problem("There's nothing left to review here. Somebody deleted or committed this work, or it's in another change now.")
    return { change, session, tab, names: namesOf(all) }
  }

  orca.panels.handle('review.load', async ({ text, view }) => {
    const { change, session, tab, names } = await changeOf(text, true)
    void askGitHub(session)
    const outline = await outlineOf(change, { view, session, names, seen: stateOf })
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
    const path = part.isCheckedOut ? join(part.folder, file.path) : null
    if (!path || !existsSync(path)) throw new Problem("This file isn't on this computer the way the change has it.")
    const { all } = await workspaces()
    const holders = all.filter((item) => isInside(path, item.path)).sort((a, b) => b.path.length - a.path.length)
    const workspace = holders.find((item) => isSame(item.path, tab.workspace)) ?? holders[0]
    if (!workspace) throw new Problem("Orca can't open this file. It isn't in one of its workspaces.")
    if (!isSame(workspace.path, tab.workspace)) await orca.host.call('workspace.open', { workspaceId: workspace.id })
    await orca.host.call('editor.open', { workspaceId: workspace.id, path: wayTo(path, workspace.path) })
    return null
  })

  orca.panels.handle('review.mark', async ({ text, isViewed, ...asked }) => {
    const { change, session } = await changeOf(text)
    const { part, file } = await findFile(change, asked, session)
    await setViewed(part, [file], isViewed)
    tellEverybody()
    return null
  })

  // The agents' server has to be there before the first agent asks for it.
  installServer().catch((error) => orca.log(`Couldn't write the file for the agents' server: ${error.message}`))
  cleanTabs().catch((error) => orca.log(`Couldn't clean up after a deleted workspace: ${error.message}`))
}

export default workerWith(realOrca)

export const deactivate = () => stop()

const isLocal = ({ hostId, path }) => (hostId ?? 'local') === 'local' && !/^[\\/]{2}wsl/i.test(path)

/** Changes when there's something new to see. The time of the look itself isn't. */
const markOf = (found) => found && JSON.stringify({ ...found, at: 0, github: { ...found.github, at: 0 }, visibility: [...found.visibility] })
