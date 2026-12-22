// Compares folders the way the computer does. Windows doesn't care about capitals or the kind of slash.
import { isAbsolute, relative } from 'node:path'

export const isSame = (a, b) => relative(a, b) === ''

/** Whether something is in a folder, or the folder itself. */
export function isInside(path, folder) {
  const way = relative(folder, path)
  return way === '' || (way !== '..' && !/^\.\.[\\/]/.test(way) && !isAbsolute(way))
}

/** The way from a folder to something in it, with forward slashes on every computer. */
export const wayTo = (path, folder) => relative(folder, path).replaceAll('\\', '/')
