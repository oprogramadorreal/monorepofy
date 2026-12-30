// Which files somebody has already looked at, and what they looked like then. A file that changed since
// isn't viewed anymore, and that's how a person finds what an agent did in the meantime.
import { join } from 'node:path'
import { homeFolder, readIfThere, replaceFile } from './home.mjs'

const file = () => join(homeFolder(), 'viewed.json')
/** Older marks go when there are more than this. */
const MOST_MARKS = 10_000

/** A pull request can have another branch in every workspace. It's the same to read. */
const keyOf = ({ source, branch, pull, apart }, { path }) => [source, pull?.branch ?? branch ?? '', path, ...(apart ? [apart] : [])].join('\n')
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

/** @returns {'viewed' | 'changed' | 'new'} */
export function stateOf(part, changed) {
  const mark = load().get(keyOf(part, changed))
  return mark ? (mark === contentOf(changed) ? 'viewed' : 'changed') : 'new'
}

export async function setViewed(part, files, isViewed) {
  const known = load()
  for (const changed of files) {
    const key = keyOf(part, changed)
    // The newest ones are at the end.
    known.delete(key)
    if (isViewed) known.set(key, contentOf(changed))
  }
  for (const key of known.keys()) {
    if (known.size <= MOST_MARKS) break
    known.delete(key)
  }
  await replaceFile(file(), JSON.stringify({ version: 1, files: [...known] }))
}

/** For the tests, which look at the file as a new process would. */
export const forget = () => (marks = undefined)
