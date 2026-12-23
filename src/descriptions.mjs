// What agents say about a change: what it's for, what each repository adds to it, and which one has to
// go first. It's in ~/.monorepofy/changes and not in the project, because it has to outlive a task
// folder: its pull requests are often still open when somebody deletes it.
import { randomBytes } from 'node:crypto'
import { mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { homeFolder, readIfThere, replaceFile } from './home.mjs'
import { isSame } from './paths.mjs'
import { Problem } from './problem.mjs'

export const changesFolder = () => join(homeFolder(), 'changes')

const LONGEST = { title: 120, why: 2000, what: 300 }
const MOST_REPOSITORIES = 60
/** How many times somebody can go on with other branches before the first ones are forgotten. */
const MOST_EARLIER = 10
/** A description that nobody touched for half a year goes when somebody writes another one. */
const KEPT_FOR_MS = 180 * 24 * 60 * 60_000

const files = () => readdirSync(changesFolder()).filter((name) => name.endsWith('.json')).map((name) => join(changesFolder(), name))

/** Every description, whoever wrote it and whatever project it's for. A file that nobody can read is as good as none. */
export function allDescriptions() {
  try {
    return files().map(read).filter(Boolean)
  } catch {
    return []
  }
}

/**
 * Whether a description is for a project. Somebody in a task folder knows the project's ID even when Orca doesn't say
 * where it is.
 * @param {string[]} [others] The IDs of the other projects in Orca. One of them can have the same folder.
 */
export const isFor = (folder, id = null, others = []) => ({ project, projectId }) => (id !== null && projectId === id) || (isSame(project, folder) && !others.includes(projectId))

export const descriptionsFor = (...where) => allDescriptions().filter(isFor(...where))

function read(file) {
  try {
    const { id, project, projectId, task, title, why, by, chats, createdAt, updatedAt, repositories, without, earlier } = JSON.parse(readIfThere(file))
    if (typeof id !== 'string' || typeof project !== 'string' || typeof title !== 'string' || !Array.isArray(repositories)) return null
    return {
      id,
      project,
      projectId: projectId ?? null,
      task: task ?? null,
      title,
      why: why ?? '',
      by: by ?? null,
      chats: Array.isArray(chats) ? chats : [],
      createdAt: Number(createdAt) || 0,
      updatedAt: Number(updatedAt) || 0,
      repositories: partsIn(repositories),
      /** What somebody took out again. A review can still have been about it. */
      without: Array.isArray(without) ? without : [],
      /** What it said before somebody went on with other branches, see `earlierOf`. */
      earlier: (Array.isArray(earlier) ? earlier : []).filter((item) => Array.isArray(item?.repositories)).map((item) => ({ updatedAt: Number(item.updatedAt) || 0, repositories: partsIn(item.repositories) }))
    }
  } catch {
    return null
  }
}

function partsIn(repositories) {
  const parts = repositories
    .filter((item) => typeof item?.name === 'string' && typeof item.branch === 'string')
    .map(({ name, branch, what, after }) => ({ name, branch, what: what ?? '', after: Array.isArray(after) ? after : [] }))
  return isOrder(parts) ? parts : parts.map((part) => ({ ...part, after: [] }))
}

/** Nobody can describe an order without a first one, but anybody can change the file. */
function isOrder(parts) {
  try {
    checkOrder(parts)
    return true
  } catch {
    return false
  }
}

/**
 * Adds to the description of a change, or starts one. What the agent leaves out stays as it was, so two
 * of them can each describe their own part.
 *
 * @param {{ title?: string, why?: string, repositories?: { name: string, what?: string, after?: string[] }[] }} said
 * @param {{ folder: string, projectId?: string | null, others?: string[], task: string | null, by: string | null, chat?: string | null, checkouts: Map<string, { branch: string | null, isLoose: boolean }>, now?: number }} context
 *   `folder` is the one of the project, and `others` are as in `isFor`. `checkouts` is what's checked
 *   out where the agent works, by the name of the repository. `chat` is Orca's ID of the chat it works in, when
 *   somebody knows it.
 */
export async function describe(said, { folder, projectId = null, others = [], task, by, chat = null, checkouts, now = Date.now() }) {
  if (said.repositories !== undefined && !Array.isArray(said.repositories)) throw new Problem('"repositories" has to be a list, with a name for each one.')
  const parts = (said.repositories ?? []).map((part) => checkPart(part ?? {}, checkouts, task))
  const title = oneLine(said.title, 'title')
  const why = long(said.why, 'why')
  return withLock(async () => {
    const known = descriptionsFor(folder, projectId, others).filter((item) => item.task === task).sort((a, b) => b.updatedAt - a.updatedAt)
    const old = task ? changeInTask(known, parts, title) : changeInFolder(known, parts, chat)
    const stranger = parts.find(({ name, what }) => what === '' && !checkouts.has(name) && !old?.repositories.some((part) => part.name === name))
    if (stranger) throw noSuchRepository(stranger.name, checkouts)
    if (!old && !title) throw new Problem('Give the change a title: a few words that say what it does for the people who use it.')
    if (!old && !parts.length) throw new Problem('Name the repositories that this change touches.')
    const repositories = new Map((old?.repositories ?? []).map((part) => [part.name, part]))
    const without = new Set(old?.without)
    for (const { name, branch, what, after } of parts) {
      const before = repositories.get(name)
      if (what === '') repositories.delete(name)
      else repositories.set(name, { name, branch, what: what ?? before?.what ?? '', after: after ?? before?.after ?? [] })
      if (what === '') without.add(name)
      else without.delete(name)
    }
    if (!repositories.size) throw new Problem('A change needs at least one repository.')
    checkOrder([...repositories.values()])
    const next = {
      version: 1,
      id: old?.id ?? newId(title),
      project: folder,
      projectId,
      task,
      title: title ?? old.title,
      why: why ?? old?.why ?? '',
      by: by ?? old?.by ?? null,
      chats: [...new Set([...(old?.chats ?? []), chat])].filter(Boolean),
      createdAt: old?.createdAt ?? now,
      updatedAt: now,
      repositories: [...repositories.values()],
      without: [...without],
      earlier: earlierOf(old, [...repositories.values()])
    }
    await replaceFile(join(changesFolder(), `${next.id}.json`), `${JSON.stringify(next, null, 2)}\n`)
    for (const file of files()) if (now - (read(file)?.updatedAt ?? now) > KEPT_FOR_MS) rmSync(file, { force: true })
    return next
  })
}

const isOut = ({ what }) => what === ''
/** Whether a description has one of these repositories, and this says yes to it. */
const isAbout = (parts, isIts = () => true) => ({ repositories }) => repositories.some((mine) => parts.some((part) => part.name === mine.name && isIts(part, mine)))
const isOnBranch = (part, { branch }) => part.branch === branch

/**
 * Which change an agent describes in the original folder: the one with these branches. A repository that it takes out
 * can be on any branch by now. Then it's from what this agent described, when somebody knows that. An older description
 * can also be why it's there.
 */
function changeInFolder(known, parts, chat) {
  const mine = known.filter(({ chats }) => chats.includes(chat))
  return known.find(isAbout(parts, isOnBranch)) ?? (mine.length ? mine : known).find(isAbout(parts, isOut)) ?? (parts.length && parts.every(isOut) ? mine[0] : undefined)
}

/**
 * And in a task folder, where everybody works on the same change, whatever the branches are called. Only another title
 * for the same repositories on other branches starts the next one.
 */
function changeInTask(known, parts, title) {
  const hasBranch = ({ repositories }) => repositories.some((mine) => parts.some((part) => isOnBranch(part, mine)))
  return known.find((item) => item.title === title) ?? known.find(isAbout(parts, isOnBranch)) ?? known.find(isAbout(parts, isOut)) ?? known.find(hasBranch) ?? (title && known.some(isAbout(parts)) ? undefined : known[0])
}

/**
 * What a description said before somebody went on with other branches, the newest first: their pull requests can still
 * be open, and wait for each other. What a newer one says about the same branches replaces it.
 */
function earlierOf(old, now) {
  if (!old) return []
  const isLeft = old.repositories.some(({ name, branch }) => now.some((part) => part.name === name && part.branch !== branch))
  const all = [...(isLeft ? [{ updatedAt: old.updatedAt, repositories: old.repositories }] : []), ...old.earlier]
  const isIn = (some) => ({ name, branch }) => some.some((part) => part.name === name && part.branch === branch)
  return all.filter(({ repositories }, index) => ![now, ...all.slice(0, index).map((newer) => newer.repositories)].some((some) => repositories.every(isIn(some)))).slice(0, MOST_EARLIER)
}

function checkPart({ name, what, after }, checkouts, task) {
  const clean = String(name ?? '').trim().replaceAll('\\', '/').replace(/^\.\//, '').replace(/\/+$/, '')
  const checkout = checkouts.get(clean)
  const adds = oneLine(what, 'what')
  // The change can still name one that isn't here anymore.
  if (adds === '') return { name: clean, branch: checkout?.branch ?? null, what: adds }
  if (!checkout) throw noSuchRepository(clean, checkouts)
  if (!checkout.branch || (checkout.isLoose && !task)) {
    const where = checkout.branch ? `is on ${checkout.branch}` : "isn't on a branch"
    throw new Problem(`${clean} ${where}, so nobody can tell this change from other work. Create a branch there first, with the same name in every repository that you change, then describe it again. If the person wants the work to stay where it is, go on without a description.`)
  }
  if (after !== undefined && !Array.isArray(after)) throw new Problem(`In ${clean}: "after" is a list of repository names.`)
  return { name: clean, branch: checkout.branch, what: adds, after: after && [...new Set(after.map((other) => String(other).trim()))] }
}

const noSuchRepository = (name, checkouts) => new Problem(`There's no repository "${name}" here. There are: ${list([...checkouts.keys()])}`)

function checkOrder(repositories) {
  if (repositories.length > MOST_REPOSITORIES) throw new Problem(`A change can have at most ${MOST_REPOSITORIES} repositories.`)
  const byName = new Map(repositories.map((part) => [part.name, part]))
  for (const { name, after } of repositories) {
    const stranger = after.find((other) => !byName.has(other))
    if (stranger) throw new Problem(`${name} waits for "${stranger}", which isn't part of this change. Describe it too, or leave it out of "after".`)
  }
  // Many can wait for the same one, and it has to be looked at only once.
  const isFine = new Set()
  const follow = (name, above) => {
    if (above.includes(name)) throw new Problem(`These wait for each other, so none of them can go first: ${[...above.slice(above.indexOf(name)), name].join(' → ')}`)
    if (isFine.has(name)) return
    for (const other of byName.get(name).after) follow(other, [...above, name])
    isFine.add(name)
  }
  for (const { name } of repositories) follow(name, [])
}

/** Undefined when it wasn't said, which isn't the same as said to be empty. */
function long(text, field) {
  if (text === undefined || text === null) return undefined
  if (typeof text !== 'string') throw new Problem(`"${field}" has to be text.`)
  if (text.length > LONGEST[field]) throw new Problem(`"${field}" is too long: ${text.length} characters, and ${LONGEST[field]} fit.`)
  return text.trim()
}

const oneLine = (text, field) => long(text, field)?.replace(/\s+/g, ' ')

const list = (names) => (names.length > 40 ? `${names.slice(0, 40).join(', ')} and ${names.length - 40} more` : names.join(', '))

/** A name that people recognise: the first words of the title and four random characters. */
function newId(title) {
  const words = title.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().match(/[a-z0-9]+/g) ?? []
  return `${words.join('-').slice(0, 40).replace(/-+$/, '') || 'change'}-${randomBytes(2).toString('hex')}`
}

/** After this long, whoever has the lock died with it. Writing takes a moment. */
const LOCK_IS_DEAD_MS = 10_000

/** Two agents can describe the same change at the same time. */
async function withLock(work) {
  const lock = join(changesFolder(), '.lock')
  mkdirSync(changesFolder(), { recursive: true })
  for (let triesLeft = 200; ; triesLeft--) {
    try {
      writeFileSync(lock, String(process.pid), { flag: 'wx' })
      break
    } catch (error) {
      if (error.code !== 'EEXIST' && error.code !== 'EPERM') throw error
      const age = Date.now() - (statSync(lock, { throwIfNoEntry: false })?.mtimeMs ?? Date.now())
      if (age > LOCK_IS_DEAD_MS) rmSync(lock, { force: true })
      else if (!triesLeft) throw new Problem('Another agent is describing a change right now. Try again in a moment.')
      else await sleep(25)
    }
  }
  try {
    return await work()
  } finally {
    rmSync(lock, { force: true })
  }
}
