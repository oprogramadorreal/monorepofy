// The file behind the review tab. Orca only gives a plugin a whole tab for a file, and only for one in
// the workspace. So there's one in .orca, which is Orca's own folder there. It says what to show.
import { lstatSync, mkdirSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { isMoved, whereIs } from './disk.mjs'
import { isRepository, isTracked } from './git.mjs'
import { readIfThere, replaceFile } from './home.mjs'
import { isInside, isSame, wayTo } from './paths.mjs'
import { Problem } from './problem.mjs'
import { readTask } from './project.mjs'

const FOLDER = '.orca/monorepofy'
const FILE = 'Review.monorepofy'
const OURS = '# Written by Monorepofy for its review tab.\n'
const IGNORE = `${OURS}*\n`

/**
 * Says what the tab shows from now on. A tab that's open follows.
 * @param {{ folder: string, identity: string, checkouts: { folder: string, identity: string }[] }} at The folder of the
 *   workspace and the checkouts of its project, as somebody saw them last, see `isMoved`.
 * @param {{ id: string, parts: string[], view?: string, part?: string, path?: string }} shown `view` is for the page, which
 *   looks at the change like that until somebody chooses another way.
 * @returns {Promise<string>} The file.
 */
export async function writeTab(at, shown) {
  const root = at.folder
  const home = await homeOf(at)
  const folder = join(home.folder, FOLDER)
  checkFolder(folder)
  await checkGit(folder, home.folder)
  // This comes last, because anybody can have moved something since.
  checkWay(at, home, folder)
  mkdirSync(folder, { recursive: true })
  if (readIfThere(join(folder, '.gitignore')) !== IGNORE) await replaceFile(join(folder, '.gitignore'), IGNORE)
  const file = join(folder, FILE)
  // The time makes sure that pressing the same file again brings it into view again.
  await replaceFile(file, `${JSON.stringify({ version: 1, workspace: root, ...shown, at: Date.now() }, null, 2)}\n`)
  return file
}

/** Nothing gets written outside of what somebody saw, and a link could lead anywhere on the computer. */
function checkWay(at, home, folder) {
  const other = [at, home].find(isMoved)
  if (other) throw new Problem(`${other.folder} isn't the same folder as at the last look. Press “Look again” first.`)
  const link = linkOnTheWay(at.folder, folder)
  if (link) throw new Problem(`${link} is a link, so the review can't be opened there.`)
}

/** Somebody else can have something with the same names. Then it stays as it is. */
function checkFolder(folder) {
  for (const path of [dirname(folder), folder]) {
    if (isLink(path)) throw new Problem(`${path} is a link, so the review can't be opened there.`)
    if (lookAt(path) && !lookAt(path).isDirectory()) throw new Problem(`The review needs the folder ${path}, and there's a file with that name. Move it somewhere else first.`)
  }
  const names = lookAt(folder) ? readdirSync(folder) : []
  const ignore = readIfThere(join(folder, '.gitignore'))
  const isOurs = Boolean(ignore?.startsWith(OURS))
  // While there's no list of what to ignore, Git still shows everything else in there. With one, it wouldn't.
  const strange = names.find((name) => (name === FILE ? !readTab(readIfThere(join(folder, FILE))) : !isOurs && !/^(Review\.monorepofy|\.gitignore)\.\d+$/.test(name)))
  if (strange) throw new Problem(`The review needs the folder ${folder}, and ${strange} in it isn't from Monorepofy. Move it somewhere else first.`)
}

/** What Git keeps isn't ours to change. Anybody can add these files too, so it's asked each time. */
async function checkGit(folder, home) {
  // Somebody can keep Orca's folder in a repository of its own.
  const repositories = [home, dirname(folder), folder].filter((path) => path === home || isRepository(path))
  const answers = await Promise.all(repositories.map((path) => isTracked(path, wayTo(folder, path) || '.')))
  if (answers.includes(true)) throw new Problem(`The review needs the folder ${folder}, and somebody committed a file in it. Take it out of Git first.`)
  if (answers.includes(null)) throw new Problem(`Git can't say what it has in ${folder}, so the review can't be opened there. Run git status in it to see why.`)
}

/**
 * Orca never deletes a task folder with a file in it that it doesn't know. But what Git ignores in a worktree
 * goes away together with it. So in a task folder, the file is in the first repository that somebody saw there.
 */
async function homeOf(at) {
  const { folder: root, checkouts } = at
  const task = isRepository(root) ? null : await readTask(root)
  // Git writes down where a checkout really is, and Orca how it got there.
  const seenAt = (path) => checkouts.find(({ folder }) => isSame(whereIs(folder) ?? folder, whereIs(path) ?? path))
  const first = task?.checkouts.find((path) => isInside(path, root) && isRepository(path) && !linkOnTheWay(root, path) && seenAt(path))
  return first ? { folder: first, identity: seenAt(first).identity } : at
}

const lookAt = (path) => lstatSync(path, { throwIfNoEntry: false })
const isLink = (path) => Boolean(lookAt(path)?.isSymbolicLink())
/** The first link between a folder and something in it, or null. */
function linkOnTheWay(root, path) {
  const names = wayTo(path, root).split('/')
  return names.map((_, index) => join(root, ...names.slice(0, index + 1))).find(isLink) ?? null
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
