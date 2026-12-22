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
 * @param {{ name: string, folder: string, members: object[] }[]} known Orca's multi-repo projects.
 */
export async function projectAt(opened, known = []) {
  const real = await realpath(opened)
  const task = (await readTask(real)) ?? (await readTask(dirname(real)))
  const here = task?.root ?? real
  const inside = await repositoriesIn(here)
  // Somebody can also open only one repository of a project, or a worktree of it.
  const alone = !inside.length && isRepository(here) ? ((await originalOf(here)) ?? here) : null
  const owner = alone && known.find(({ members }) => members.some((member) => isSame(member.folder, alone)))
  const folder = owner?.folder ?? (await originalFolder(here, inside))
  const isTask = Boolean(folder) && !isSame(folder, here)
  const scanned = isTask ? await repositoriesIn(folder) : inside
  const project = owner ?? (folder && known.find((item) => isSame(item.folder, folder)))
  // What somebody chose in Orca's project settings wins over what happens to be in the folder.
  const chosen = project ? project.members.map((member) => ({ ...member, name: isInside(member.folder, folder) ? nameOf(member.folder, folder) : member.name })) : scanned
  // A task can still have a repository that isn't in the project anymore.
  const repos = withoutDoubles(isTask ? [...chosen, ...inside] : chosen)
  return {
    name: project?.name ?? basename(folder ?? here),
    folder: folder ?? here,
    here,
    isTask,
    isMultiRepo: Boolean(project),
    repos,
    leftOut: project ? scanned.filter((repo) => !repos.some((item) => isSame(item.folder, repo.folder))).map(({ name }) => name) : []
  }
}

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

/**
 * The folder with the original repositories. Every worktree of a task knows its original, and that one
 * is in the same place there as the worktree is here.
 */
async function originalFolder(here, inside) {
  if (inside.some((repo) => isInside(repo.folder, here))) return here
  const votes = new Map()
  for (const { way, folder } of inside) {
    let root = folder
    for (const _ of way.split('/').filter(Boolean)) root = dirname(root)
    if (isSame(join(root, way), folder)) votes.set(root, (votes.get(root) ?? 0) + 1)
  }
  const [best] = [...votes].sort((a, b) => b[1] - a[1])
  return best?.[0] ?? null
}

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
    const { id, branchName, members } = JSON.parse(await readFile(file, 'utf8'))
    if (typeof id !== 'string' || !Array.isArray(members)) return null
    return { root, id, branch: branchName ?? null, checkouts: members.map(({ checkoutPath }) => checkoutPath).filter((path) => typeof path === 'string') }
  } catch {
    return null
  }
}

/** How far above a worktree its task folder can be. A member can be in client/project. */
const LEVELS = 4

/**
 * Where a worktree belongs. The task folder has to name it too: a folder that happens to be inside one
 * isn't part of that task.
 */
export async function placeOf(worktree) {
  let root = dirname(worktree)
  for (let level = 0; level < LEVELS; level++) {
    const task = await readTask(root)
    if (task) {
      const paths = await Promise.all(task.checkouts.map((path) => realpath(path).catch(() => path)))
      return paths.some((path) => isSame(path, worktree)) ? { kind: 'task', id: `task:${task.id}`, root, name: basename(root) } : outside(worktree)
    }
    root = dirname(root)
  }
  return outside(worktree)
}

/** A worktree that Orca's task folders know nothing about. It can have been made by hand. */
const outside = (worktree) => ({ kind: 'worktree', id: `worktree:${worktree}`, root: worktree, name: basename(worktree) })
