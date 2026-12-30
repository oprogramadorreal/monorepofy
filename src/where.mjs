// Finds the workspace in Orca that has the repositories of a pull request. Somebody can be anywhere when they hear about
// one, and an agent has to start where it can read all of the change.
import { createHash } from 'node:crypto'
import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { isRepository, lookAt } from './git.mjs'
import { gitHubRepo, learnHosts } from './github.mjs'
import { isSame } from './paths.mjs'
import { projectAt } from './project.mjs'
import { gitFolders, readRepository } from './repository.mjs'

/** More places than this at a time only happen to people with hundreds of repositories. */
const MOST_PLACES = 60

const isOriginal = (folder) => lstat(join(folder, '.git')).then((found) => found.isDirectory(), () => false)

/**
 * The workspaces where an agent can start, the best ones first: the one in front, then each project, then single
 * repositories. One that's in a group has all of that group, because the others are in folders of their own.
 * @param {{ path: string, name: string }[]} workspaces The ones on this computer.
 * @param {{ path: string } | null} front
 * @param {object[]} projects See `projectsInOrca`.
 * @returns {Promise<{ id: string, folder: string, name: string, isHere: boolean, isGroup: boolean, own: string[], repos: Map<string, { name: string, folder: string, gitFolder: string, remote: string }> }[]>}
 *   `repos` is by the name on GitHub, in small letters, and `own` are the ones that are in this very folder. The `id` says
 *   nothing about the path, so a panel can have it.
 */
export async function placesIn(workspaces, front, projects) {
  const isProject = (path) => projects.some(({ folder, isGroup }) => !isGroup && isSame(folder, path))
  const others = workspaces.filter(({ path }) => !front || !isSame(path, front.path))
  const single = await Promise.all(others.map(async ({ path }) => !isProject(path) && (await isOriginal(path))))
  const wanted = [...(front ? [front] : []), ...others.filter(({ path }) => isProject(path)), ...others.filter((_, index) => single[index])].slice(0, MOST_PLACES)
  // Every workspace of a group has the same repositories, and each of them only has to be read once.
  const known = new Map()
  return (await Promise.all(wanted.map(async ({ path, name }) => {
    try {
      const { repos, isGroup, group } = await projectAt(path, projects, { isQuick: true })
      // A workspace that is one repository isn't a project with repositories in it.
      const all = repos.length ? repos.map((repo) => ({ name: repo.name, folder: repo.checkout ?? repo.folder })) : [{ name, folder: path }]
      const found = await onGitHub(all, known)
      const own = [...found].filter(([, repo]) => !isGroup || repo.name === group.mine).map(([slug]) => slug)
      return { id: createHash('sha256').update(path).digest('hex').slice(0, 16), folder: path, name: isGroup ? group.mine : name, isHere: path === front?.path, isGroup, own, repos: found }
    } catch {
      // Somebody deleted the folder.
      return null
    }
  }))).filter((place) => place?.repos.size)
}

async function onGitHub(repos, known) {
  const readOnce = (folder) => {
    if (!known.has(folder)) known.set(folder, readAt(folder))
    return known.get(folder)
  }
  const read = (await Promise.all(repos.map(async ({ name, folder }) => {
    const found = await readOnce(folder)
    return found && { name, folder, ...found }
  }))).filter(Boolean)
  await learnHosts(read.flatMap(({ remotes }) => remotes.map(({ url }) => url)))
  const found = new Map()
  for (const { remotes, ...repo } of read) {
    for (const { name: remote, url } of remotes) {
      const slug = gitHubRepo(url)?.toLowerCase()
      if (slug && !found.has(slug)) found.set(slug, { ...repo, remote })
    }
  }
  return found
}

/** Where the remotes of a repository are, and where Git keeps everything of it. */
async function readAt(folder) {
  if (!isRepository(folder)) return null
  const { remotes = [] } = (await readRepository(folder)) ?? (await lookAt(folder)) ?? {}
  return { remotes, gitFolder: (await gitFolders(folder)).shared }
}

/**
 * The first of these places that has the most of a change, or null when none has any of it. In a group, every workspace has
 * all of it. Then it's one of a repository that the change is about.
 */
export function placeFor({ pulls }, places) {
  const slugs = pulls.map(({ repo }) => repo.toLowerCase())
  const count = ({ repos }) => slugs.filter((slug) => repos.has(slug)).length
  const isAbout = ({ own }) => Number(own.some((slug) => slugs.includes(slug)))
  const [best] = places.toSorted((a, b) => count(b) - count(a) || isAbout(b) - isAbout(a))
  return best && count(best) ? best : null
}

/** A change with where each of its repositories is in that place, as `here`. */
export const inPlace = (change, place) => ({ ...change, pulls: change.pulls.map((pull) => ({ ...pull, here: place?.repos.get(pull.repo.toLowerCase()) ?? null })) })
