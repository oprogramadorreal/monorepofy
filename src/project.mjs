// Finds what belongs to a project: its repositories, and every place where somebody works on them. In
// one of Orca's multi-repo projects those are the original folder, and a task folder for each workspace. When each
// repository is a project of its own, a group in Orca's sidebar can hold them together, and each one has its own workspaces.
import { lstat, readFile, realpath } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { isRepository, isShared, reposIn } from './git.mjs'
import { isTogether, markOf, saidAbout } from './groups.mjs'
import { isInside, isSame, keyOf, wayTo } from './paths.mjs'
import { checkoutsOf, gitFolderOf, originalOf, readRepository } from './repository.mjs'

/** Orca leaves this in every task folder. */
const MANIFEST = '.orca-task-folder.json'

/**
 * The project that an open folder belongs to. It's the same one from the original folder and from any
 * of its task folders. The panel and the agents both ask this, so they see the same one.
 * @param {{ id: string, name: string, folder: string, members: object[] | null }[]} known Orca's projects and groups, see
 *   `projectsInOrca`.
 * @param {{ isQuick?: boolean }} [how] With `isQuick`, it's only about which repositories belong to a group, and not about
 *   where somebody works on them, or what else is in their folder.
 * @returns {Promise<{ id: string | null, name: string, folder: string, here: string, isTask: boolean, isMultiRepo: boolean, isGroup: boolean, group: object | null, repos: { name: string, folder: string, checkout: string | null, remote: string | null, base: string | null, about: string | null, task: { branch: string | null } | null, isWorktree?: boolean }[], leftOut: string[] }>}
 *   The `folder` of a repository is the one that the project has. `checkout` is where somebody works on it who has this
 *   folder open, or null when that's in another one. In a task folder, `task` has the branch that it's for. For a `group`,
 *   see `groupAt`. It can also be one that isn't a project, and then there's only this repository.
 */
export async function projectAt(opened, all = [], { isQuick = false } = {}) {
  const known = all.filter(({ isGroup }) => !isGroup)
  const real = await realpath(opened)
  const around = await taskAround(real)
  const task = (await readTask(real)) ?? (around?.isPart ? around : null)
  const here = task?.root ?? real
  const inside = await checkoutsIn(here)
  // Somebody can also open only one repository of a project, or a worktree of it.
  const itself = isRepository(here) ? await checkoutAt(here, '') : null
  const alone = inside.length ? null : itself
  const project = closest(await fittingIn(known, { task, here, inside, alone }), here, around?.project)
  // What somebody put into the folder of a task has to do with that one, and not with a group. A project where somebody chose
  // this repository counts more too. But what else is in the folder of a repository, like a submodule, doesn't.
  const isTheirs = Boolean(project || around) || (itself && !alone && (await fittingIn(known, { task, here, inside, alone: itself })).length > 0)
  const group = itself && !isTheirs ? await groupAt(itself, all.filter(({ isGroup }) => isGroup), known, isQuick) : null
  if (group?.isGroup) return group
  // What somebody chose for a project is the original there, also when it's a worktree of something else.
  const isChosen = Boolean(project) && (isSame(project.folder, here) || Boolean(alone && project.members?.some((member) => isSame(member.folder, here))))
  const isTask = Boolean(task) || (!isChosen && (alone ? !isSame(alone.original, here) : inside.length > 0 && !inside.some(({ original }) => isInside(original, here))))
  // Without a word from Orca, it's only what's here. The originals can be in a folder with all kinds of others.
  const folder = project?.folder ?? here
  const isHome = isSame(folder, here)
  const scanned = isHome ? inside : await checkoutsIn(folder)
  // What somebody chose in Orca's project settings wins over what happens to be in the folder.
  const chosen = project?.members
    ? await Promise.all(membersOf(project).map(async (member) => ({ ...(await checkoutAt(member.folder, '')), ...member })))
    : isTask && isHome ? [] : scanned.map((item) => ({ ...item, folder: isInside(item.original, folder) ? item.original : item.at }))
  // A task can still have a repository that isn't in the project anymore.
  const repos = distinct(isTask ? [...chosen, ...inside.map((item) => ({ ...item, folder: item.original }))] : chosen)
  const isOf = ({ git }) => (item) => isSame(item.git, git)
  const checkoutOf = (repo) => {
    if (isHome && !isTask) return repo.folder
    const all = (alone ? [alone] : inside).filter(isOf(repo))
    return (all.find(({ way }) => way === repo.name) ?? all[0])?.at ?? null
  }
  /** Where everybody works in a task folder. Only Orca writes that down. */
  const taskIn = (checkout) => ({ branch: (checkout && task?.branches.find(({ folder: at }) => isSame(at, checkout))?.branch) ?? task?.branch ?? null })
  return {
    id: task?.project ?? project?.id ?? null,
    name: project?.name ?? basename(folder),
    folder,
    here,
    isTask,
    isMultiRepo: Boolean(project?.members),
    isGroup: false,
    group,
    repos: repos.map((repo) => ({
      name: repo.name,
      folder: repo.folder,
      checkout: checkoutOf(repo),
      remote: repo.remote ?? null,
      base: repo.base ?? null,
      about: repo.about ?? null,
      task: isTask ? taskIn(checkoutOf(repo)) : null
    })),
    leftOut: project?.members ? scanned.filter((item) => !repos.some(isOf(item))).map(({ name }) => name) : []
  }
}

/**
 * The project that a repository belongs to when Orca only has it on its own, in a group with others. Everybody has the
 * same one from any of these repositories. When nobody knows whether they belong together, this only says what the group is.
 * @returns {Promise<object | null>} As in `projectAt`, with `isGroup`. Or only the `group`: its ID, the names of its
 *   repositories and which one is `mine`, a `mark` that is another one when others are in it, whether it `isTogether`, what the person `said` about that, and which
 *   `strangers` are in the same folder.
 */
async function groupAt(alone, groups, projects, isQuick) {
  const all = await Promise.all(groups.map(async (group) => ({ ...group, members: distinct(await Promise.all(membersOf(group).map(async (member) => ({ ...member, git: await gitFolderOf(member.folder) })))) })))
  const isMine = ({ git }) => isSame(git, alone.git)
  const found = all.find(({ members }) => members.length > 1 && members.some(isMine))
  if (!found) return null
  const { id, name, folder, strangers, members } = found
  const isIt = isTogether(found)
  const group = { id, mark: markOf(members), names: members.map((member) => member.name), mine: members.find(isMine).name, folder, isTogether: isIt, said: saidAbout(found), strangers }
  if (!isIt) return group
  const branch = isQuick ? null : await ownBranchAt(alone.at)
  return {
    id,
    name,
    // Without one of their own, there's no folder that says anything about all of them.
    folder: folder ?? alone.at,
    here: alone.at,
    isTask: false,
    isMultiRepo: false,
    isGroup: true,
    group,
    repos: await Promise.all(members.map(async (member) => {
      const checkout = isMine(member) ? alone.at : ((branch && (await checkoutOn(branch, member, projects))) ?? member.folder)
      return { name: member.name, folder: member.folder, checkout, remote: member.remote, base: member.base, about: member.about, task: null, isWorktree: !isSame(checkout, member.folder) }
    })),
    leftOut: folder && !isQuick ? (await checkoutsIn(folder)).filter(({ git }) => !members.some((member) => isSame(member.git, git))).map((item) => item.name) : []
  }
}

/** The branch in a checkout, when it's only for some work. On one like main, everybody is. */
async function ownBranchAt(folder) {
  const look = await readRepository(folder)
  return look?.branch && !isShared(look, look.branch) ? look.branch : null
}

/**
 * Where a repository of a group has the same branch as the one that's open. With a workspace for each repository, that's
 * how one change looks. Null when it's nowhere, or in something that belongs to another project.
 */
async function checkoutOn(branch, member, projects) {
  const found = (await checkoutsOf(member.folder)).find((item) => item.branch === branch)
  if (!found || isSame(found.folder, member.folder)) return found?.folder ?? null
  const isTheirs = ({ folder, members }) => members?.some((other) => isSame(other.folder, found.folder)) || (isInside(found.folder, folder) && !isInside(member.folder, folder))
  return (await placeOf(found.folder)).project || projects.some(isTheirs) ? null : found.folder
}

/** Every one of Orca's projects that what's open can be from. Where one is says more than what else is in there. */
async function fittingIn(known, { task, here, inside, alone }) {
  // Orca writes into a task folder which project it's for. Its repositories can all be from somewhere else.
  if (task) return known.filter(({ id }) => id === task.project)
  const exact = known.filter(({ folder }) => isSame(folder, here))
  if (exact.length) return exact
  // Worktrees that somebody made by hand are in the same places as their originals.
  if (!alone) {
    const alike = ({ folder }) => inside.filter(({ way, original }) => isSame(join(folder, way), original)).length
    const most = Math.max(1, ...known.map(alike))
    return known.filter((project) => alike(project) === most)
  }
  const withMember = (isIts) => known.filter(({ members }) => members?.some(({ folder }) => isIts(folder)))
  const chosen = withMember((folder) => isSame(folder, here))
  if (chosen.length) return chosen
  const gitFolders = new Map(await Promise.all(known.flatMap(({ members }) => members ?? []).map(async ({ folder }) => [folder, await gitFolderOf(folder)])))
  return withMember((folder) => isSame(gitFolders.get(folder), alone.git))
}

/**
 * Several projects can have the same repository, and one can be in the folder of another one. Then it's most likely the
 * one that's closest around this folder, in whatever order Orca names them. A task folder says whose it is.
 */
function closest(projects, here, around) {
  const rank = ({ id, folder }) => [Number(id === around), Number(isInside(here, folder)), folder.length]
  return projects.toSorted((a, b) => rank(b).map((value, index) => value - rank(a)[index]).find(Boolean) ?? 0)[0] ?? null
}

/** The repositories of one of Orca's projects, with the names that they have there. In a plain folder, nobody chose any. */
export const membersOf = ({ folder, members }) => distinct((members ?? []).map((member) => ({ ...member, name: folder && isInside(member.folder, folder) ? nameOf(member.folder, folder) : member.name })))

/** Every checkout in a folder. One that is a repository can still hold others. Then it's one of them, under its own name. */
async function checkoutsIn(folder) {
  const ways = await reposIn(folder)
  if (ways.length && isRepository(folder)) ways.unshift('')
  return Promise.all(ways.map((way) => checkoutAt(folder, way)))
}

/** `original` is the folder of the repository itself, and `git` is where that keeps everything. All its worktrees have the same. */
async function checkoutAt(folder, way) {
  const at = join(folder, way)
  return { name: way || basename(folder), way, at, original: (await originalOf(at)) ?? at, git: await gitFolderOf(at) }
}

const nameOf = (path, folder) => wayTo(path, folder) || basename(folder)

/** Each repository once, with a name of its own. A worktree next to its repository isn't another one. */
function distinct(repos) {
  const kept = []
  for (const same of Map.groupBy(repos, ({ git, folder }) => keyOf(git ?? folder)).values()) {
    const repo = same.find(({ at, original }) => at && original && isSame(at, original)) ?? same[0]
    let name = repo.name
    // Two repositories in different folders can have the same name.
    for (let number = 2; kept.some((item) => item.name === name); number++) name = `${repo.name} (${number})`
    kept.push({ ...repo, name })
  }
  return kept.sort((a, b) => (a.name.toLowerCase() < b.name.toLowerCase() ? -1 : 1))
}

/** What Orca wrote down about the task in a folder, or null when it isn't a task folder. */
export async function readTask(root) {
  try {
    const file = join(root, MANIFEST)
    if (!(await lstat(file)).isFile()) return null
    const { id, projectId, branchName, members } = JSON.parse(await readFile(file, 'utf8'))
    if (typeof id !== 'string' || !Array.isArray(members)) return null
    const there = members.filter(({ checkoutPath }) => typeof checkoutPath === 'string')
    return { root, id, project: projectId ?? null, branch: branchName ?? null, branches: there.map(({ checkoutPath, branch }) => ({ folder: checkoutPath, branch: branch ?? null })), checkouts: there.map(({ checkoutPath }) => checkoutPath) }
  } catch {
    return null
  }
}

/** How far above a worktree its task folder can be. A member can be in client/project. */
const LEVELS = 4

/**
 * The task whose folder a worktree is in, or null. It's only `isPart` of the task when that one names it too: it can
 * also just happen to be in there.
 */
async function taskAround(worktree) {
  let root = dirname(worktree)
  for (let level = 0; level < LEVELS; level++) {
    const task = await readTask(root)
    if (task) {
      const paths = await Promise.all(task.checkouts.map((path) => realpath(path).catch(() => path)))
      return { ...task, isPart: paths.some((path) => isSame(path, worktree)) }
    }
    root = dirname(root)
  }
  return null
}

/** Where a worktree belongs. One that Orca's task folders know nothing about can have been made by hand. */
export async function placeOf(worktree) {
  const task = await taskAround(worktree)
  const project = task?.project ?? null
  if (task?.isPart) return { kind: 'task', id: `task:${task.id}`, root: task.root, name: basename(task.root), project }
  return { kind: 'worktree', id: `worktree:${worktree}`, root: worktree, name: basename(worktree), project }
}
