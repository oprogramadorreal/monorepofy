// Reads the files of a checkout, and never through a link. What a link points to can be anywhere on the
// computer, and a folder can have become one since Git listed the files in it.
import { constants, lstatSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { open, readlink } from 'node:fs/promises'
import { join } from 'node:path'

/** A longer file is only said to be there. */
const MOST_BYTES_READ = 1024 * 1024
/** Windows doesn't have this one. */
const NOT_THROUGH_A_LINK = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)

/** Where a folder really is, once every link on the way there is followed. Null when it leads nowhere. */
export function whereIs(folder) {
  try {
    return realpathSync(folder)
  } catch {
    return null
  }
}

/**
 * Which folder is at a path: where it really is, which one it is for the disk, and for Git. People can keep their
 * projects behind a link, and that's fine. But when this is different from what it was at the last look, somebody put
 * another link, another folder or another worktree in the same place. Null when there's nothing.
 */
export function identityOf(folder) {
  const real = whereIs(folder)
  // The disk can give the number of a deleted folder to the next one, so when it was made counts too.
  const idOf = (path) => {
    const found = statSync(path, { bigint: true, throwIfNoEntry: false })
    return found ? [`${found.dev}-${found.ino}-${found.birthtimeNs}`, found.isFile() ? readFileSync(path, 'utf8') : ''] : []
  }
  try {
    return real && JSON.stringify([real, idOf(real), idOf(join(real, '.git'))])
  } catch {
    // Somebody is changing it right now.
    return null
  }
}

/**
 * Whether there's something else at a path than when somebody looked at it.
 * @param {{ folder: string, identity: string | null }} at The folder, and which one it was then, see `identityOf`.
 */
export const isMoved = ({ folder, identity }) => !identity || identityOf(folder) !== identity

/**
 * The files in a folder that somebody looked at, by their path as Git writes it. It remembers which folders are
 * links, so use it for one look only.
 */
export function filesIn(at) {
  const { folder } = at
  const isElsewhere = isMoved(at)
  const links = new Map()
  const lookAt = (path, options) => {
    try {
      return lstatSync(join(folder, path), { throwIfNoEntry: false, ...options }) ?? null
    } catch {
      return null
    }
  }
  /** Whether one of the folders on the way to a file is a link. */
  const isBehindLink = (path) => {
    if (isElsewhere) return true
    const parent = path.slice(0, Math.max(0, path.lastIndexOf('/')))
    if (!parent) return false
    if (!links.has(parent)) links.set(parent, isBehindLink(parent) || Boolean(lookAt(parent)?.isSymbolicLink()))
    return links.get(parent)
  }
  /** What's at a path. Null when nothing is, or when nobody should look. */
  const stat = (path, options) => (isBehindLink(path) ? null : lookAt(path, options))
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
        return found.size > MOST_BYTES_READ ? null : await readHere(at, path)
      } catch {
        // Deleted meanwhile.
        return Buffer.alloc(0)
      }
    }
  }
}

/** Something on the way can become a link right before this opens the file. So it looks again at what it has open. */
async function readHere(at, path) {
  const file = await open(join(at.folder, path), NOT_THROUGH_A_LINK)
  try {
    const content = await file.readFile()
    const [opened, there] = [await file.stat({ bigint: true }), filesIn(at).stat(path, { bigint: true })]
    return opened.ino === there?.ino ? content : Buffer.alloc(0)
  } finally {
    await file.close()
  }
}
