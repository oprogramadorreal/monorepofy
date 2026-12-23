// Git LFS keeps large files somewhere else. In the repository there's only a short text for each of them,
// and Git asks LFS for it. LFS then keeps a copy of the file, and looking at a repository must not leave
// anything behind. So nobody asks LFS here, and this works out the same text.
import { createHash } from 'node:crypto'
import { createReadStream, existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

/** With these settings, Git compares the file itself. */
export const WITHOUT_LFS = ['clean=', 'smudge=', 'process=', 'required=false'].flatMap((setting) => ['-c', `filter.lfs.${setting}`])

/** Whether some files of a repository can be in LFS. Asking Git about each one takes longer. */
export async function mayUseLfs({ folder, gitFolder }) {
  if (existsSync(join(gitFolder, 'lfs'))) return true
  const rules = await Promise.all([join(folder, '.gitattributes'), join(gitFolder, 'info/attributes')].map((file) => readFile(file, 'utf8').catch(() => '')))
  return rules.some((text) => /\bfilter=lfs\b/.test(text))
}

const FIRST_LINE = 'version https://git-lfs.github.com/spec/v1\n'
/** The text is never longer than this. */
const MOST_BYTES_IN_TEXT = 1024

/** The IDs from before, by file. Reading a large one takes a while. */
const known = new Map()

/**
 * The ID that Git gives to the text for a file.
 * @param {{ size: number, mtimeMs: number }} found What's there.
 * @param {'sha1' | 'sha256'} kind How this repository makes its IDs.
 * @returns {Promise<string | null>} Null when nobody can read the file.
 */
export async function idInLfs(file, { size, mtimeMs }, kind) {
  const mark = `${size} ${mtimeMs} ${kind}`
  if (known.get(file)?.mark === mark) return known.get(file).id
  try {
    const text = await textFor(file, size)
    const id = createHash(kind).update(`blob ${text.length}\0`).update(text).digest('hex')
    known.set(file, { mark, id })
    return id
  } catch {
    return null
  }
}

async function textFor(file, size) {
  if (size <= MOST_BYTES_IN_TEXT) {
    const content = await readFile(file)
    // An empty file stays as it is. And without LFS on the computer, the text itself is what's in the folder.
    if (!content.length || content.toString().startsWith(FIRST_LINE)) return content
  }
  const hash = createHash('sha256')
  let length = 0
  for await (const part of createReadStream(file)) {
    hash.update(part)
    length += part.length
  }
  return Buffer.from(`${FIRST_LINE}oid sha256:${hash.digest('hex')}\nsize ${length}\n`)
}
