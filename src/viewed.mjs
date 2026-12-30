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
/** What was in a file before and after. When it's still the same, nobody has to look again. */
export const contentOf = ({ before, after }) => `${before ?? ''}..${after ?? ''}`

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

/** What somebody has read of a file in two steps: what was committed, and then what came after that. Null when there's a gap. */
function inTwoSteps(committed, loose) {
  if (!committed || !loose) return null
  const [[start, middle], [next, end]] = [committed, loose].map((mark) => mark.split('..'))
  return middle === next ? { end, content: `${start}..${end}` } : null
}

/**
 * Whether somebody has read a file of some work, the way that they look at it now. Who read both halves read all of it. But
 * not the other way around: what a commit adds and somebody takes out again after that is in neither end of the whole.
 * @param {string} way One of `WAYS`.
 * @returns {'viewed' | 'changed' | 'new'}
 */
export function stateOf(part, changed, way = 'all') {
  const markFor = (name) => load().get(keyOf(part, changed, name))
  const content = contentOf(changed)
  if (WAYS.some((name) => markFor(name) === content) || inTwoSteps(markFor('committed'), markFor('loose'))?.content === content) return 'viewed'
  if (markFor(way)) return 'changed'
  // Somebody only read all of it, and then it changed. What isn't committed is where that shows.
  const all = markFor('all')
  const whole = all && way === 'loose' ? part.files?.find(({ path }) => path === changed.path) : null
  return whole && contentOf(whole) !== all ? 'changed' : 'new'
}

export async function setViewed(part, files, isViewed, way = 'all') {
  const known = load()
  for (const changed of files) {
    // Somebody committed what they read before this. So now they have read a longer way to the last commit.
    const read = inTwoSteps(known.get(keyOf(part, changed, 'committed')), known.get(keyOf(part, changed, 'loose')))
    if (isViewed && way === 'loose' && read?.end === (changed.before ?? '')) known.set(keyOf(part, changed, 'committed'), read.content)
    // Who wants to read all of it again wants that for both halves.
    const isGone = (name) => name === way || (!isViewed && ((way === 'all' && name !== 'pull') || known.get(keyOf(part, changed, name)) === contentOf(changed)))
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
