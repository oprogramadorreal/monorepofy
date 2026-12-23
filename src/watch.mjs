// Notices when something in a project changes, so nobody has to press a button.
import { watch } from 'node:fs'
import { join } from 'node:path'
import { whereIs } from './disk.mjs'
import { isInside, keyOf } from './paths.mjs'

/** Linux can only watch one folder at a time, and a project has thousands. There, somebody has to look again. */
export const canWatch = process.platform !== 'linux'

/** Nobody works on these by hand, and there are many of them. The review tab has its own file, which is no work either. */
const NOISE = /(^|[\\/])(node_modules|\.orca[\\/]monorepofy|\.git[\\/](objects|lfs|fsmonitor--daemon|.*\.lock))([\\/]|$)/

const QUIET_MS = 250
const LONGEST_WAIT_MS = 1500
/** With more than this, it's quicker to look at everything. */
const MOST_PATHS = 2000

/** Whoever watches a folder hears about everything in it, but not about what's behind a link. */
function outermost(folders) {
  const all = [...new Map(folders.map((folder) => [keyOf(folder), { folder, real: whereIs(folder) ?? folder }])).values()]
  return all.filter((item) => !all.some((other) => other !== item && isInside(item.folder, other.folder) && isInside(item.real, other.real))).map(({ folder }) => folder)
}

/** @param {(paths: string[] | null) => void} onChange Null when something changed and nobody knows what. */
export function watchFolders(onChange) {
  const watchers = new Map()
  let paths = new Set()
  let isLost = false
  let timer
  let since = 0
  let isOver = false

  const tell = () => {
    const found = isLost ? null : [...paths]
    paths = new Set()
    isLost = false
    since = 0
    onChange(found)
  }
  const notice = (path) => {
    if (path && paths.size < MOST_PATHS) paths.add(path)
    else isLost = true
    since ||= Date.now()
    clearTimeout(timer)
    timer = setTimeout(tell, Math.max(0, Math.min(QUIET_MS, since + LONGEST_WAIT_MS - Date.now())))
  }
  const stop = (folder) => {
    watchers.get(folder)?.close()
    watchers.delete(folder)
  }

  return {
    /**
     * Watches these folders from now on, with everything in them, and no others.
     * @returns {string[]} The ones that it didn't watch before.
     */
    set(wanted) {
      // Somebody can still be busy when it's closed.
      if (isOver) return []
      const folders = outermost(wanted)
      for (const folder of watchers.keys()) if (!folders.includes(folder)) stop(folder)
      const added = folders.filter((folder) => !watchers.has(folder))
      for (const folder of added) {
        try {
          const watcher = watch(folder, { recursive: true }, (_, file) => {
            if (!file) notice(null)
            else if (!NOISE.test(file)) notice(join(folder, file))
          })
          // The folder is gone. Holding on to it could keep others from making it again.
          watcher.on('error', () => {
            stop(folder)
            notice(null)
          })
          watchers.set(folder, watcher)
        } catch {
          // It isn't there anymore, or the computer has no more of these. The next look finds out.
        }
      }
      return added
    },
    close() {
      isOver = true
      clearTimeout(timer)
      for (const folder of [...watchers.keys()]) stop(folder)
    }
  }
}
