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

const isLoose = ({ uncommitted }) => uncommitted > 0
/** The ways to look at a change, and when each one says something that the first one doesn't. */
const VIEWS = {
  all: ['All work', () => true],
  committed: ['Committed', (parts) => parts.some(({ commits }) => commits.length) && parts.some(isLoose)],
  loose: ['Not committed', (parts) => parts.some(isLoose)],
  pull: ['On GitHub', (parts) => parts.some((part) => part.pull && (part.pull.head !== part.head || isLoose(part)))]
}

/** The files that nobody reads line by line. The page keeps them closed. */
const UNREAD = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|deno\.lock|Cargo\.lock|poetry\.lock|uv\.lock|Pipfile\.lock|Gemfile\.lock|composer\.lock|packages\.lock\.json|go\.sum|flake\.lock)$|\.(min\.(js|css)|map|snap)$/

/**
 * @param {object} change
 * @param {{ view: string, session: object, names?: Map<string, string>, seen?: (part: object, file: object, way?: string) => string, wanted?: { part?: string, path?: string } }} context
 *   `wanted` is what somebody pressed in the panel. It's always there, however many files come before it.
 */
export async function outlineOf(change, { view, session, names, seen = () => 'new', wanted = {} }) {
  const views = Object.keys(VIEWS).filter((id) => VIEWS[id][1](change.parts))
  // It was there a moment ago, until somebody committed the rest.
  const shown = views.includes(view) ? view : 'all'
  const isWanted = (part, file) => part.id === wanted.part && file.path === wanted.path
  let room = wanted.path ? MOST_FILES - 1 : MOST_FILES
  const parts = []
  for (const part of change.parts) {
    const { groups, problem } = await groupsOf(part, shown, session)
    const isLess = shown !== 'all' && !groups.length && !problem
    if (isLess) continue
    parts.push({
      ...partView(part, change, { names, seen }),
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
        const fits = [...files].sort(byFolder).filter((file) => isWanted(part, file) || room-- > 0)
        return { id, title, moreFiles: files.length - fits.length, files: fits.map((file) => outlineFile(part, file, seen, shown)) }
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

const statusOf = ({ isUntracked, status }) => (isUntracked ? 'new' : { A: 'added', D: 'deleted', R: 'renamed', C: 'copied', T: 'type' }[status] ?? 'changed')

const outlineFile = (part, file, seen, view) => ({
  path: file.path,
  from: file.from,
  status: statusOf(file),
  added: file.added,
  removed: file.removed,
  // The page asks for a patch again when this isn't the same anymore.
  mark: contentOf(file),
  seen: seen(part, file, view),
  isLoose: Boolean(file.isLoose),
  // What's staged of a file that's only partly that. It can become more while the file stays the same.
  staged: file.staged ?? '',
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
    if (!look || !part.loose) return { groups, problem: `Git can't compare the files in ${part.repo}.` }
    // Each file is there once, with everything since the last commit. The panel has the same ones.
    const range = { from: head ?? (await emptyTree(folder)), to: null }
    const kinds = Map.groupBy(part.loose.map(withStage(look)), ({ stage }) => stage)
    const titles = { conflicts: 'With conflicts', staged: 'Staged', partly: 'Partly staged', unstaged: kinds.size > 1 ? 'Not staged' : '' }
    for (const [id, title] of Object.entries(titles)) if (kinds.has(id)) groups.push(group(id, title, range, kinds.get(id)))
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
 * Adds how much of a file is ready for the next commit, as `git status` says it. With another name, it can have two lines
 * about that. And the line about a new name is the only one that says that the old one is gone.
 */
function withStage({ files }) {
  const byName = new Map(files.map((file) => [file.path, file]))
  const byOldName = new Map(files.filter(({ from, state }) => from && state.includes('R')).map((file) => [file.from, { ...file, isStaged: file.state[0] === 'R', isUnstaged: file.state[1] === 'R' }]))
  return (file) => {
    const lines = [...namesOf(file).map((name) => byName.get(name)), byOldName.get(file.path)].filter(Boolean)
    const staged = lines.find(({ isStaged }) => isStaged)
    if (lines.some(({ isConflict }) => isConflict)) return { ...file, stage: 'conflicts' }
    if (!staged) return { ...file, stage: 'unstaged' }
    return lines.some(({ isUnstaged, isNew }) => isUnstaged || isNew) ? { ...file, stage: 'partly', staged: staged.index.id } : { ...file, stage: 'staged' }
  }
}

/**
 * One half of a file that's partly staged: what's ready for the next commit, or what somebody did after that. The two
 * together can look like nothing, when the second one takes back the first.
 */
async function halfOf(part, file, { half, isWhole }, session) {
  const look = session.lookAt(part.folder)
  // When the page has the old name as a file of its own, it isn't part of this one.
  const found = look && (await looseFiles(look, { withRenames: Boolean(file.from) }))
  const files = (half === 'staged' ? found?.staged : found?.unstaged) ?? []
  const names = new Set(namesOf(file))
  const its = files.find(({ path }) => path === file.path) ?? files.find((item) => namesOf(item).some((name) => names.has(name)))
  if (!its) return { text: '', isMissing: true }
  const range = half === 'staged' ? { from: part.head ?? (await emptyTree(part.folder)), to: 'index' } : { from: 'index', to: null }
  // A file can be new when all of it counts, and only changed since it was staged.
  return { ...(await patchOf(part, range, its, linesAround(isWhole))), status: statusOf(its) }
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

/** What changed in one file of the page. With `half`, only what's staged of it, or only what isn't, see `halfOf`. */
export async function patchFor(change, asked, session) {
  const { part, group: { range }, file } = await findFile(change, asked, session)
  // Git takes along what isn't committed. Since the last look, it can have become part of something else.
  if (file.isLoose && (await isSwitched(part.folder, part.branch))) return { text: '', isMissing: true }
  if (file.stage === 'partly' && ['staged', 'unstaged'].includes(asked.half)) return halfOf(part, file, asked, session)
  // When only a commit changes it, what else is on the disk isn't part of the work.
  return patchOf(part, range.to === null && !file.isLoose ? { ...range, to: part.head } : range, file, linesAround(asked.isWhole))
}

/** How many lines to show around each change. */
const linesAround = (isWhole) => (isWhole ? 1_000_000 : 3)
