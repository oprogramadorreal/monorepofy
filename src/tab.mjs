// The file behind the review tab. Orca only gives a plugin a whole tab for a file, and only for one in
// the workspace. So there's one in .orca, which is Orca's own folder there. It says what to show.
import { lstatSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { isRepository } from './git.mjs'
import { readIfThere, replaceFile } from './home.mjs'
import { isInside } from './paths.mjs'
import { Problem } from './problem.mjs'
import { readTask } from './project.mjs'

const FILE = 'Review.monorepofy'
const IGNORE = '# Written by Monorepofy for its review tab.\n*\n'

/**
 * Says what the tab shows from now on. A tab that's open follows.
 * @param {string} root The folder of the workspace.
 * @param {{ id: string, parts: string[], part?: string, path?: string }} shown
 * @returns {Promise<string>} The file.
 */
export async function writeTab(root, shown) {
  const folder = join(await homeOf(root), '.orca', 'monorepofy')
  // A link could lead anywhere on the computer.
  for (const path of [dirname(folder), folder]) if (isLink(path)) throw new Problem(`${path} is a link, so the review can't be opened there.`)
  mkdirSync(folder, { recursive: true })
  if (readIfThere(join(folder, '.gitignore')) !== IGNORE) await replaceFile(join(folder, '.gitignore'), IGNORE)
  const file = join(folder, FILE)
  // The time makes sure that pressing the same file again brings it into view again.
  await replaceFile(file, `${JSON.stringify({ version: 1, workspace: root, ...shown, at: Date.now() }, null, 2)}\n`)
  return file
}

/**
 * Orca never deletes a task folder with a file in it that it doesn't know. But what Git ignores in a worktree
 * goes away together with it. So in a task folder, the file is in the first repository.
 */
async function homeOf(root) {
  if (isRepository(root)) return root
  const task = await readTask(root)
  return task?.checkouts.find((path) => isInside(path, root) && isRepository(path) && !isLink(path)) ?? root
}

const isLink = (path) => Boolean(lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink())

/** What a file says, or null when it isn't one of these. Anybody can write one, so nothing in it is taken for granted. */
export function readTab(text) {
  try {
    const { workspace, id, parts, part, path, at } = JSON.parse(text)
    if (typeof workspace !== 'string' || typeof id !== 'string') return null
    const some = (value) => (typeof value === 'string' ? value : null)
    return { workspace, id, parts: Array.isArray(parts) ? parts.filter(some) : [], part: some(part), path: some(path), at: Number(at) || 0 }
  } catch {
    return null
  }
}
