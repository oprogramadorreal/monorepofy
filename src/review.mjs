// What the review page shows: the files of one change, for each way to look at it, and their patches.
import { emptyTree, filesBetween, looseFiles, patchOf, startOfPull } from './git.mjs'
import { namesOf } from './paths.mjs'
import { Problem } from './problem.mjs'
import { relatedTo } from './related.mjs'
import { isSwitched } from './repository.mjs'
import { authorsOf, cardOf, commitsIn, nameOf, notesOf, partView } from './view.mjs'
import { contentOf } from './viewed.mjs'

/** The most files on one page. Orca doesn't let an answer have more than ten thousand things in it. */
const MOST_FILES = 3000
const MOST_COMMITS = 30

/** The ways to look at a change, and when each one says something that the first one doesn't. */
const VIEWS = {
  all: ['All work', () => true],
  committed: ['Committed', (part) => part.commits.length && part.uncommitted],
  loose: ['Not committed', (part) => part.uncommitted],
  pull: ['On GitHub', ({ pull, head, uncommitted }) => pull && (pull.head !== head || uncommitted)]
}

/** The files that nobody reads line by line. The page keeps them closed. */
const UNREAD = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|deno\.lock|Cargo\.lock|poetry\.lock|uv\.lock|Pipfile\.lock|Gemfile\.lock|composer\.lock|packages\.lock\.json|go\.sum|flake\.lock)$|\.(min\.(js|css)|map|snap)$/

/**
 * @param {object} change
 * @param {{ view: string, session: object, names?: Map<string, string>, seen?: (part: object, file: object) => string }} context
 */
export async function outlineOf(change, { view, session, names, seen = () => 'new' }) {
  const isThere = (id) => change.parts.some((part) => VIEWS[id][1](part))
  const views = Object.keys(VIEWS).filter((id) => id === 'all' || isThere(id))
  // It was there a moment ago, until somebody committed the rest.
  const shown = views.includes(view) ? view : 'all'
  let room = MOST_FILES
  const parts = []
  for (const part of change.parts) {
    const { groups, problem } = await groupsOf(part, shown, session)
    const isLess = shown !== 'all' && !groups.length && !problem
    if (isLess) continue
    const { files: _, moreFiles: __, ...about } = partView(part, change, { names, seen })
    parts.push({
      ...about,
      name: nameOf(part),
      source: part.source,
      into: part.into,
      isOnDisk: Boolean(part.isCheckedOut),
      notes: notesOf(part, change.parts),
      problem: problem ?? part.problem ?? '',
      commits: part.commits.slice(0, MOST_COMMITS).map(({ id, title, author, date, agents }) => ({ id: id.slice(0, 7), title, author, date, agents })),
      moreCommits: Math.max(0, commitsIn(part) - MOST_COMMITS),
      related: relatedTo(change, part, session.found.visibility, session.found.changes)?.text ?? '',
      groups: groups.map(({ id, title, files }) => {
        const fits = [...files].sort(byFolder).slice(0, room)
        room -= fits.length
        return { id, title, moreFiles: files.length - fits.length, files: fits.map((file) => outlineFile(part, file, seen)) }
      })
    })
  }
  return { ...cardOf(change, { names, seen }), authors: authorsOf(change), why: change.why ?? '', view: shown, views: views.map((id) => ({ id, label: VIEWS[id][0] })), parts }
}

/** The files of a folder stay together, before the ones in the folders inside it. */
function byFolder({ path: a }, { path: b }) {
  const [folderA, folderB] = [a, b].map((path) => path.slice(0, path.lastIndexOf('/') + 1))
  return folderA === folderB ? (a < b ? -1 : 1) : folderA < folderB ? -1 : 1
}

const outlineFile = (part, file, seen) => ({
  path: file.path,
  from: file.from,
  status: file.isUntracked ? 'new' : { A: 'added', D: 'deleted', R: 'renamed', C: 'copied', T: 'type' }[file.status] ?? 'changed',
  added: file.added,
  removed: file.removed,
  // The page asks for a patch again when this isn't the same anymore.
  mark: contentOf(file),
  seen: seen(part, file),
  isLoose: Boolean(file.isLoose),
  isFolded: UNREAD.test(file.path),
  note: file.isLinked ? 'link' : file.isConflict ? 'conflict' : file.isUndone ? 'undone' : file.isBinary ? 'binary' : file.isLarge ? 'large' : ''
})

/** The files of one repository in one view, with what each group of them is compared with. */
async function groupsOf(part, view, session) {
  const { folder, base, head, pull } = part
  const group = (id, title, range, files) => (files === null ? null : { id, title, range, files })
  const groups = []
  const onlyOnGitHub = () => ({ groups, problem: `This computer doesn't have the commits of #${pull.number} yet. Fetch ${part.repo} in Source Control to see them here, or open it on GitHub.` })
  if (view === 'all') {
    if (part.files.length) groups.push(group('all', '', { from: base, to: part.uncommitted ? null : head }, part.files))
    else if (part.isAway && pull?.files) return onlyOnGitHub()
  } else if (view === 'committed' && part.commits.length) {
    const range = { from: base, to: head }
    groups.push(group('committed', '', range, await filesBetween(part, range)))
  } else if (view === 'loose' && part.uncommitted) {
    const look = session.lookAt(folder)
    const found = look && (await looseFiles(look))
    if (!found) return { groups, problem: `Git can't compare the files in ${part.repo}.` }
    const from = head ?? (await emptyTree(folder))
    // Other files can be loose in the same folder, from before the task.
    const names = new Set(part.files.filter(({ isLoose }) => isLoose).flatMap(namesOf))
    const isIts = (file) => namesOf(file).some((name) => names.has(name))
    const [conflicts, staged, unstaged] = [found.conflicts, found.staged, found.unstaged].map((files) => files.filter(isIts))
    if (conflicts.length) groups.push(group('conflicts', 'With conflicts', { from, to: null }, conflicts))
    if (staged.length) groups.push(group('staged', 'Staged', { from, to: 'index' }, staged))
    if (unstaged.length) groups.push(group('unstaged', groups.length ? 'Not staged' : '', { from: 'index', to: null }, unstaged))
  } else if (view === 'pull' && pull) {
    const look = session.lookAt(folder)
    const start = look && pull.isHere && (await startOfPull(look, pull.head, pull))
    if (!start) return onlyOnGitHub()
    const range = { from: start.base, to: pull.head }
    groups.push(group('pull', '', range, await filesBetween(part, range)))
  }
  return groups.includes(null) ? { groups: groups.filter(Boolean), problem: `Git can't compare the files in ${part.repo}.` } : { groups }
}

/**
 * Finds a file of the page again. What it asks for comes from outside, so only what's in the list counts. In a group,
 * another repository can have the name of the first one by now, and `source` is the folder of the one that the page shows.
 */
export async function findFile(change, { view, part: id, source, group: groupId, path }, session) {
  const part = change.parts.find((item) => item.id === id && (source === undefined || item.source === source))
  const { groups } = part ? await groupsOf(part, view, session) : { groups: [] }
  const group = groups.find((item) => item.id === groupId)
  const file = group?.files.find((item) => item.path === path)
  if (!file) throw new Problem("This file isn't part of the change anymore.")
  return { part, group, file }
}

/** What changed in one file of the page. */
export async function patchFor(change, asked, session) {
  const { part, group: { range }, file } = await findFile(change, asked, session)
  // Git takes along what isn't committed. Since the last look, it can have become part of something else.
  if (file.isLoose && (await isSwitched(part.folder, part.branch))) return { text: '', isMissing: true }
  // When only a commit changes it, what else is on the disk isn't part of the work.
  return patchOf(part, range.to === null && !file.isLoose ? { ...range, to: part.head } : range, file, asked.isWhole ? 1_000_000 : 3)
}
