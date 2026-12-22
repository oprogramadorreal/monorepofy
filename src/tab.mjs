// The file behind the review tab. Orca only gives a plugin a whole tab for a file, and only for one in
// the workspace. So there's one in .orca, which is Orca's own folder there. It says what to show.
import { existsSync, lstatSync, mkdirSync, rmdirSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { homeFolder, readIfThere, replaceFile } from './home.mjs'
import { isSame } from './paths.mjs'
import { Problem } from './problem.mjs'
import { readTask } from './project.mjs'

const FILE = 'Review.monorepofy'
const IGNORE = '# Written by Monorepofy for its review tab.\n*\n'
const folderIn = (root) => join(root, '.orca', 'monorepofy')

/** Which task folders have such a file, so that it doesn't stay behind when Orca deletes one. */
const listFile = () => join(homeFolder(), 'tabs.json')

function tasksWithTab() {
  try {
    return JSON.parse(readIfThere(listFile())).tasks.filter((root) => typeof root === 'string')
  } catch {
    return []
  }
}

const saveTasks = (tasks) => replaceFile(listFile(), JSON.stringify({ version: 1, tasks }))

/**
 * Says what the tab shows from now on. A tab that's open follows.
 * @param {string} root The folder of the workspace.
 * @param {{ id: string, parts: string[], part?: string, path?: string }} shown
 * @returns {Promise<string>} The file.
 */
export async function writeTab(root, shown) {
  const folder = folderIn(root)
  // A link could lead anywhere on the computer.
  for (const path of [join(root, '.orca'), folder]) {
    if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Problem(`${path} is a link, so the review can't be opened there.`)
  }
  mkdirSync(folder, { recursive: true })
  if (readIfThere(join(folder, '.gitignore')) !== IGNORE) await replaceFile(join(folder, '.gitignore'), IGNORE)
  const file = join(folder, FILE)
  // The time makes sure that pressing the same file again brings it into view again.
  await replaceFile(file, `${JSON.stringify({ version: 1, workspace: root, ...shown, at: Date.now() }, null, 2)}\n`)
  if (await readTask(root)) {
    const tasks = tasksWithTab()
    if (!tasks.some((task) => isSame(task, root))) await saveTasks([...tasks, root])
  }
  return file
}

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

/** Whether this plugin put a review tab in a workspace. */
export const hasTab = (root) => existsSync(join(folderIn(root), FILE))

/**
 * Orca leaves a task folder where it is when there's a file in it that it doesn't know. So this takes its
 * own files away once Orca is done with the folder, and never anything else.
 */
export async function cleanTabs() {
  const tasks = tasksWithTab()
  const kept = []
  for (const root of tasks) {
    if (existsSync(join(root, '.orca-task-folder.json'))) {
      kept.push(root)
      continue
    }
    const folder = folderIn(root)
    const isLink = [join(root, '.orca'), folder].some((path) => lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink())
    if (isLink) continue
    for (const file of [FILE, '.gitignore']) attempt(() => unlinkSync(join(folder, file)))
    // Only empty folders can be removed like this.
    for (const empty of [folder, join(root, '.orca'), root]) attempt(() => rmdirSync(empty))
  }
  if (kept.length !== tasks.length) await saveTasks(kept)
}

function attempt(work) {
  try {
    work()
  } catch {
    // It's gone already, or somebody else's files are in it.
  }
}
