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
 * repositories.
 * @param {{ path: string, name: string }[]} workspaces The ones on this computer.
 * @param {{ path: string } | null} front
 * @param {object[]} projects See `projectsInOrca`.
 * @returns {Promise<{ id: string, folder: string, name: string, isHere: boolean, repos: Map<string, { name: string, folder: string, gitFolder: string, remote: string }> }[]>}
 *   `repos` is by the name on GitHub, in small letters. The `id` says nothing about the path, so a panel can have it.
 */
export async function placesIn(workspaces, front, projects) {
  const isProject = (path) => projects.some(({ folder }) => isSame(folder, path))
  const others = workspaces.filter(({ path }) => !front || !isSame(path, front.path))
  const single = await Promise.all(others.map(async ({ path }) => !isProject(path) && (await isOriginal(path))))
  const wanted = [...(front ? [front] : []), ...others.filter(({ path }) => isProject(path)), ...others.filter((_, index) => single[index])].slice(0, MOST_PLACES)
  return (await Promise.all(wanted.map(async ({ path, name }) => {
    try {
      const { repos } = await projectAt(path, projects)
      // A workspace that is one repository isn't a project with repositories in it.
      const all = repos.length ? repos.map((repo) => ({ name: repo.name, folder: repo.checkout ?? repo.folder })) : [{ name, folder: path }]
      return { id: createHash('sha256').update(path).digest('hex').slice(0, 16), folder: path, name, isHere: path === front?.path, repos: await onGitHub(all) }
    } catch {
      // Somebody deleted the folder.
      return null
    }
  }))).filter((place) => place?.repos.size)
}

async function onGitHub(repos) {
  const read = (await Promise.all(repos.map(async ({ name, folder }) => {
    if (!isRepository(folder)) return null
    const { remotes = [] } = (await readRepository(folder)) ?? (await lookAt(folder)) ?? {}
    return { name, folder, remotes, gitFolder: (await gitFolders(folder)).shared }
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

/** The first of these places that has the most of a change, or null when none has any of it. */
export function placeFor({ pulls }, places) {
  const count = ({ repos }) => pulls.filter(({ repo }) => repos.has(repo.toLowerCase())).length
  const [best] = places.toSorted((a, b) => count(b) - count(a))
  return best && count(best) ? best : null
}

/** A change with where each of its repositories is in that place, as `here`. */
export const inPlace = (change, place) => ({ ...change, pulls: change.pulls.map((pull) => ({ ...pull, here: place?.repos.get(pull.repo.toLowerCase()) ?? null })) })
