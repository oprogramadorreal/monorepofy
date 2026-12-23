// Reads the files of a checkout, and never through a link. What a link points to can be anywhere on the
// computer, and a folder can have become one since Git listed the files in it.
import { constants, lstatSync } from 'node:fs'
import { readFile, readlink } from 'node:fs/promises'
import { join } from 'node:path'

/** A longer file is only said to be there. */
const MOST_BYTES_READ = 1024 * 1024
/** Windows doesn't have this one. */
const NOT_THROUGH_A_LINK = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)

/** The files in a folder, by their path as Git writes it. It remembers which folders are links, so use it for one look only. */
export function filesIn(folder) {
  const links = new Map()
  const lookAt = (path) => {
    try {
      return lstatSync(join(folder, path), { throwIfNoEntry: false }) ?? null
    } catch {
      return null
    }
  }
  /** Whether one of the folders on the way to a file is a link. */
  const isBehindLink = (path) => {
    const parent = path.slice(0, Math.max(0, path.lastIndexOf('/')))
    if (!parent) return false
    if (!links.has(parent)) links.set(parent, isBehindLink(parent) || Boolean(lookAt(parent)?.isSymbolicLink()))
    return links.get(parent)
  }
  /** What's at a path. Null when nothing is, or when nobody should look. */
  const stat = (path) => (isBehindLink(path) ? null : lookAt(path))
  return {
    isBehindLink,
    stat,
    /** Another one whenever the file changes. */
    mark(path) {
      const found = stat(path)
      return found ? `${found.size}-${found.mtimeMs}` : 'gone'
    },
    /** What a file says, or null when it's too much. For Git, what a link says is where it points to. */
    async read(path) {
      const found = stat(path)
      try {
        if (found?.isSymbolicLink()) return Buffer.from(await readlink(join(folder, path)))
        if (!found?.isFile()) return Buffer.alloc(0)
        return found.size > MOST_BYTES_READ ? null : await readFile(join(folder, path), { flag: NOT_THROUGH_A_LINK })
      } catch {
        // Deleted meanwhile.
        return Buffer.alloc(0)
      }
    }
  }
}
