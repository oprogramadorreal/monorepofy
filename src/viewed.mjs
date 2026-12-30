// Which files somebody has already looked at, and what they looked like then. A file that changed since
// isn't viewed anymore, and that's how a person finds what an agent did in the meantime.
import { join } from 'node:path'
import { homeFolder, readIfThere, replaceFile } from './home.mjs'

const file = () => join(homeFolder(), 'viewed.json')
/** Older marks go when there are more than this. */
const MOST_MARKS = 10_000

/**
 * The ways to look at a file, see `VIEWS` in review.mjs. What's committed and what isn't are the two halves of all work, and
 * somebody can read them apart. So each way has a mark of its own.
 */
const WAYS = ['all', 'committed', 'loose', 'pull']
/** A pull request can have another branch in every workspace. It's the same to read. */
const keyOf = ({ source, branch, pull, apart }, { path }, way) => [source, pull?.branch ?? branch ?? '', path, ...(apart ? [apart] : []), ...(way === 'all' ? [] : [`(${way})`])].join('\n')
const MODE = ' mode'
const UNDONE = 'undone'
/**
 * What somebody sees of a file: what was in it before and after, and whether its mode changed too. When it's still the same,
 * nobody has to look again. One that's back to how it was shows nothing at all, whatever a commit does with it.
 */
export const contentOf = ({ before, after, isSameMode, isUndone }) => (isUndone ? UNDONE : `${before ?? ''}..${after ?? ''}${before && after && isSameMode === false ? MODE : ''}`)

let marks
/** Only one process writes this file, so reading it once is enough. */
function load() {
  if (marks) return marks
  try {
    marks = new Map(JSON.parse(readIfThere(file())).files)
  } catch {
    marks = new Map()
  }
  return marks
}

/** Whether somebody who read this has seen all of a file. */
const covers = (read, content) => read === content || read === `${content}${MODE}`
/** What was in the file before, and after. */
const endsOf = (mark) => mark.replace(MODE, '').split('..')

/** What somebody has read of a file in two steps: what was committed, and then what came after that. Null when there's a gap. */
function inTwoSteps(committed, loose) {
  if (!committed || !loose) return null
  const [[start, middle], [next, end]] = [committed, loose].map(endsOf)
  const mode = [committed, loose].some((mark) => mark.endsWith(MODE)) ? MODE : ''
  return middle === next ? { start, end, content: `${start}..${end}${mode}` } : null
}
const stepsCover = (steps, content) => Boolean(steps) && (covers(steps.content, content) || (content === UNDONE && steps.start === steps.end))

/**
 * Whether somebody has read a file of some work, the way that they look at it now. Who read both halves read all of it. But
 * not the other way around: what a commit adds and somebody takes out again after that is in neither end of the whole.
 * @param {string} way One of `WAYS`.
 * @returns {'viewed' | 'changed' | 'new'}
 */
export function stateOf(part, changed, way = 'all') {
  const markFor = (name) => load().get(keyOf(part, changed, name))
  const content = contentOf(changed)
  const steps = inTwoSteps(markFor('committed'), markFor('loose'))
  if (WAYS.some((name) => covers(markFor(name), content)) || stepsCover(steps, content)) return 'viewed'
  if (markFor(way)) return 'changed'
  const sameIn = (files) => files?.find(({ path }) => path === changed.path)
  if (way === 'loose') {
    // Somebody only read all of it, and then it changed. What isn't committed is where that shows.
    const [all, whole] = [markFor('all'), sameIn(part.files)]
    return all && whole && !covers(all, contentOf(whole)) ? 'changed' : 'new'
  }
  if (way === 'pull') return 'new'
  // Or they read it before anything was committed, when that was all of it.
  const [loose, now] = [markFor('loose'), sameIn(part.loose)]
  const start = changed.before ?? ''
  const wasAll = loose && (endsOf(loose)[0] === start || (now && contentOf(now) === content))
  return wasAll || steps?.start === start ? 'changed' : 'new'
}

export async function setViewed(part, files, isViewed, way = 'all') {
  const known = load()
  for (const changed of files) {
    // Somebody committed what they read before this. So now they have read a longer way to the last commit.
    const [committed, loose] = ['committed', 'loose'].map((name) => known.get(keyOf(part, changed, name)))
    const read = inTwoSteps(committed, loose)
    if (isViewed && way === 'loose' && read?.end === (changed.before ?? '')) known.set(keyOf(part, changed, 'committed'), read.content)
    // Who wants to read all of it again wants that for both halves, also when it's a pull request that has the same.
    const isInSteps = way === 'all' || stepsCover(read, contentOf(changed))
    const isGone = (name) => name === way || (!isViewed && ((isInSteps && name !== 'pull') || covers(known.get(keyOf(part, changed, name)), contentOf(changed))))
    // The newest ones are at the end.
    for (const name of WAYS.filter(isGone)) known.delete(keyOf(part, changed, name))
    if (isViewed) known.set(keyOf(part, changed, way), contentOf(changed))
  }
  for (const key of known.keys()) {
    if (known.size <= MOST_MARKS) break
    known.delete(key)
  }
  await replaceFile(file(), JSON.stringify({ version: 1, files: [...known] }))
}

/** For the tests, which look at the file as a new process would. */
export const forget = () => (marks = undefined)
