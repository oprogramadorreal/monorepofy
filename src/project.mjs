// Finds what belongs to a project: its repositories, and every place where somebody works on them. In
// one of Orca's multi-repo projects those are the original folder, and a task folder for each workspace.
import { lstat, readFile, realpath } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { isRepository, reposIn } from './git.mjs'
import { isInside, isSame, wayTo } from './paths.mjs'
import { originalOf } from './repository.mjs'

/** Orca leaves this in every task folder. */
const MANIFEST = '.orca-task-folder.json'

/**
 * The project that an open folder belongs to. It's the same one from the original folder and from any
 * of its task folders.
 * @param {{ id: string, name: string, folder: string, members: object[] | null }[]} known Orca's projects, see
 *   `projectsInOrca`.
 */
export async function projectAt(opened, known = []) {
  const real = await realpath(opened)
  const around = await taskAround(real)
  const task = (await readTask(real)) ?? (around?.isPart ? around : null)
  const here = task?.root ?? real
  const inside = await repositoriesIn(here)
  // Somebody can also open only one repository of a project, or a worktree of it.
  const alone = !inside.length && isRepository(here) ? ((await originalOf(here)) ?? here) : null
  const fitting = known.filter(({ id, folder, members }) => {
    // Orca writes into a task folder which project it's for. Its repositories can all be from somewhere else.
    if (task) return id === task.project
    if (alone) return members?.some((member) => isSame(member.folder, alone))
    // Worktrees that somebody made by hand are in the same places as their originals.
    return isSame(folder, here) || inside.some((repo) => isSame(join(folder, repo.way), repo.folder))
  })
  // Several projects can have the same repository. Then it's most likely the one that this folder is in.
  const project = fitting.find(({ id, folder }) => id === around?.project || isInside(here, folder)) ?? fitting[0]
  const isTask = Boolean(task) || (alone ? !isSame(alone, here) : inside.length > 0 && !inside.some((repo) => isInside(repo.folder, here)))
  // Without a word from Orca, it's only what's here. The originals can be in a folder with all kinds of others.
  const folder = project?.folder ?? here
  const scanned = isSame(folder, here) ? inside : await repositoriesIn(folder)
  // What somebody chose in Orca's project settings wins over what happens to be in the folder.
  const chosen = project?.members ? membersOf(project) : scanned
  // A task can still have a repository that isn't in the project anymore.
  const repos = withoutDoubles(isTask ? [...chosen, ...inside] : chosen)
  return {
    id: task?.project ?? project?.id ?? null,
    name: project?.name ?? basename(folder),
    folder,
    here,
    isTask,
    isMultiRepo: Boolean(project?.members),
    repos,
    leftOut: project?.members ? scanned.filter((repo) => !repos.some((item) => isSame(item.folder, repo.folder))).map(({ name }) => name) : []
  }
}

/** The repositories of one of Orca's projects, with the names that they have there. In a plain folder, nobody chose any. */
export const membersOf = ({ folder, members }) => withoutDoubles((members ?? []).map((member) => ({ ...member, name: isInside(member.folder, folder) ? nameOf(member.folder, folder) : member.name })))

/** A folder that is a repository can still hold others. Then it's one of them, under its own name. */
async function repositoriesIn(folder) {
  const names = await reposIn(folder)
  if (names.length && isRepository(folder)) names.unshift('')
  return Promise.all(names.map(async (way) => {
    const checkout = join(folder, way)
    return { name: way || basename(folder), way, folder: (await originalOf(checkout)) ?? checkout, remote: null, base: null, about: null }
  }))
}

const nameOf = (path, folder) => wayTo(path, folder) || basename(folder)

function withoutDoubles(repos) {
  const kept = []
  for (const repo of repos) {
    if (kept.some((item) => isSame(item.folder, repo.folder))) continue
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
    return { root, id, project: projectId ?? null, branch: branchName ?? null, checkouts: members.map(({ checkoutPath }) => checkoutPath).filter((path) => typeof path === 'string') }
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
