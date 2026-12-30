// The groups in Orca's sidebar. Somebody can have every repository as a project of its own, and the ones that belong
// together in one group. But people also put projects in a group that have nothing to do with each other. So this says how
// sure anybody can be, and keeps what the person said about it.
import { createHash } from 'node:crypto'
import { basename, dirname, join, parse } from 'node:path'
import { homeFolder, readIfThere, replaceFile } from './home.mjs'
import { isInside, isSame, keyOf } from './paths.mjs'

/** What the ID of a group starts with, so nobody takes it for one of Orca's projects. */
const GROUP = 'group:'
export const isGroupId = (id) => typeof id === 'string' && id.startsWith(GROUP)

/**
 * The groups with several repositories. Orca only says which projects are in the same one, and not what it's called. When
 * they have a folder of their own too, they belong together: nothing else that Orca knows is in there. In a folder with
 * all kinds of projects, a group can mean anything.
 * @param {{ name: string, folder: string, group: string | null, isGit: boolean }[]} all Every project in Orca that is on
 *   this computer and shows in its sidebar.
 * @param {string} home The person's home folder.
 * @returns {{ id: string, isGroup: true, name: string, folder: string | null, strangers: string[], members: object[] }[]}
 *   They look like the projects from `projectsInOrca`. `folder` is the one of their own, or null when they have none.
 *   `strangers` are the others that are in the folder around them.
 */
export function groupsIn(all, home) {
  return [...Map.groupBy(all.filter(({ group }) => group), ({ group }) => group)].flatMap(([id, some]) => {
    // Somebody can move them around in the sidebar, and their names have to stay the same.
    const members = some.filter(({ isGit }) => isGit).sort((a, b) => (a.folder < b.folder ? -1 : 1))
    if (members.length < 2) return []
    const around = folderAround(members.map(({ folder }) => folder), home)
    const strangers = around ? all.filter(({ group, folder }) => group !== id && isInside(folder, around) && !isSame(folder, around)).map(({ name }) => name).sort() : []
    const folder = strangers.length ? null : around
    return [{
      id: `${GROUP}${id}`,
      isGroup: true,
      name: folder ? basename(folder) : shortList(members.map(({ name }) => name)),
      folder,
      strangers,
      members: members.map(({ name, folder: at }) => ({ name, folder: at, remote: null, base: null, about: null }))
    }]
  })
}

/** The closest folder that all of these are in. Null when that's the home folder or one around it, where everything is. */
function folderAround(folders, home) {
  let at = folders[0]
  while (!folders.every((folder) => isInside(folder, at))) {
    if (at === dirname(at)) return null
    at = dirname(at)
  }
  return at === parse(at).root || isInside(home, at) ? null : at
}

const shortList = (names) => (names.length > 3 ? `${names.slice(0, 2).join(', ')} and ${names.length - 2} more` : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`)

/** Another one as soon as other repositories are in the group. */
export const markOf = (members) => createHash('sha1').update(JSON.stringify(members.map(({ folder }) => keyOf(folder)).sort())).digest('hex').slice(0, 12)

// ---- What the person said ----------------------------------------------------------------------

const file = () => join(homeFolder(), 'groups.json')

function allSaid() {
  try {
    const said = JSON.parse(readIfThere(file()))
    return said && typeof said === 'object' && !Array.isArray(said) ? said : {}
  } catch {
    return {}
  }
}

/** Whether they said that a group belongs together or not. Null when nobody said anything. It's read each time, so it counts everywhere right away. */
export function saidAbout({ id }) {
  const said = allSaid()
  return Object.hasOwn(said, id) && ['together', 'apart'].includes(said[id]) ? said[id] : null
}

/** Whether the repositories of a group are one project. What the person said counts more than any folder. */
export const isTogether = (group) => (saidAbout(group) ?? (group.folder ? 'together' : 'apart')) === 'together'

export const sayAbout = (id, isIt) => replaceFile(file(), `${JSON.stringify({ ...allSaid(), [id]: isIt ? 'together' : 'apart' }, null, 2)}\n`)
