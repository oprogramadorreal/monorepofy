// Reads the text of a patch and finds out what to show in each line. It knows nothing about the page.

/**
 * @typedef {{ kind: ' ' | '+' | '-', text: string, old: number | null, new: number | null, parts?: { text: string, isChanged: boolean }[], hasNoEnd?: boolean }} Line
 * @typedef {{ title: string, oldStart: number, newStart: number, lines: Line[] }} Hunk
 */

/**
 * The hunks of a patch, and what it says about the file itself.
 * @returns {{ hunks: Hunk[], notes: string[], isBinary: boolean }}
 */
export function readPatch(text) {
  const hunks = []
  const notes = []
  let isBinary = false
  let hunk = null
  let before = 0
  let after = 0
  let leftBefore = 0
  let leftAfter = 0
  const lines = text.split('\n')
  if (lines.at(-1) === '') lines.pop()
  for (const line of lines) {
    // Inside a hunk, only the numbers in its title say where it ends. A line of code can look like anything.
    if (hunk && (leftBefore > 0 || leftAfter > 0 || line.startsWith('\\'))) {
      const kind = line[0]
      if (kind === '\\') {
        if (hunk.lines.length) hunk.lines.at(-1).hasNoEnd = true
        continue
      }
      const isOld = kind !== '+'
      const isNew = kind !== '-'
      hunk.lines.push({ kind: kind === '+' || kind === '-' ? kind : ' ', text: line.slice(1), old: isOld ? before++ : null, new: isNew ? after++ : null })
      if (isOld) leftBefore--
      if (isNew) leftAfter--
      continue
    }
    const head = line.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/)
    if (head) {
      before = Number(head[1])
      leftBefore = Number(head[2] ?? 1)
      after = Number(head[3])
      leftAfter = Number(head[4] ?? 1)
      hunks.push((hunk = { title: head[5], oldStart: before, newStart: after, lines: [] }))
    } else if (/^Binary files .* differ$/.test(line)) isBinary = true
    else if (/^old mode/.test(line)) notes.push('Its permissions changed.')
    else if (line === 'new file mode 120000') notes.push('This is a link.')
    else if (/^(new|deleted) file mode 160000|^index .* 160000$/.test(line)) notes.push('This is another repository inside this one.')
  }
  // Nobody would see what's different.
  if (hunks.length && hunks.every(({ lines: all }) => hasSameWords(all))) notes.push('Only its line endings changed.')
  for (const { lines: all } of hunks) markWords(all)
  return { hunks, notes, isBinary }
}

const withoutEnding = ({ text, hasNoEnd = false }) => `${hasNoEnd} ${text.replace(/\r$/, '')}`
const hasSameWords = (lines) => [...pairsIn(lines)].every(({ removed, added }) => removed.length === added.length && removed.every((old, index) => withoutEnding(old) === withoutEnding(added[index])))

/** A run of removed lines, and the added ones that took their place. */
export function* pairsIn(lines) {
  for (let i = 0; i < lines.length; ) {
    if (lines[i].kind === ' ') {
      yield { same: lines[i++], removed: [], added: [] }
      continue
    }
    const removed = []
    const added = []
    while (lines[i]?.kind === '-') removed.push(lines[i++])
    while (lines[i]?.kind === '+') added.push(lines[i++])
    yield { same: null, removed, added }
  }
}

/** Marks the words that changed, in lines that took the place of others. */
function markWords(lines) {
  for (const { removed, added } of pairsIn(lines)) {
    if (removed.length !== added.length) continue
    removed.forEach((old, index) => {
      const found = compareWords(old.text, added[index].text)
      if (found) [old.parts, added[index].parts] = found
    })
  }
}

const LONGEST_LINE = 1000
const MOST_STEPS = 60_000
/** With less than this in common, it's another line and not a changed one. */
const LEAST_COMMON = 0.4

/**
 * What changed between two lines, word by word. Null when they have too little in common for that to help.
 * @returns {[{ text: string, isChanged: boolean }[], { text: string, isChanged: boolean }[]] | null}
 */
export function compareWords(before, after) {
  if (before === after || before.length > LONGEST_LINE || after.length > LONGEST_LINE) return null
  const a = wordsIn(before)
  const b = wordsIn(after)
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let end = 0
  while (end < a.length - start && end < b.length - start && a.at(-1 - end) === b.at(-1 - end)) end++
  const [middleA, middleB] = [a.slice(start, a.length - end), b.slice(start, b.length - end)]
  if (middleA.length * middleB.length > MOST_STEPS) return null
  const [sameA, sameB] = commonIn(middleA, middleB)
  const isSame = (index, words, same) => index < start || index >= words.length - end || same.has(index - start)
  const count = (words, same) => words.reduce((total, word, index) => total + (isSame(index, words, same) ? word.trim().length : 0), 0)
  const length = Math.max(before.replace(/\s/g, '').length, after.replace(/\s/g, '').length)
  if (length && Math.min(count(a, sameA), count(b, sameB)) / length < LEAST_COMMON) return null
  const parts = (words, same) => {
    const joined = []
    words.forEach((text, index) => {
      const isChanged = !isSame(index, words, same)
      if (joined.at(-1)?.isChanged === isChanged) joined.at(-1).text += text
      else joined.push({ text, isChanged })
    })
    return joined
  }
  return [parts(a, sameA), parts(b, sameB)]
}

const wordsIn = (text) => text.match(/[\p{L}\p{N}_$]+|\s+|[^\p{L}\p{N}_$\s]/gu) ?? []

/** Which words two lists have in common, in the same order. */
function commonIn(a, b) {
  const rows = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1))
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) rows[i][j] = a[i] === b[j] ? rows[i + 1][j + 1] + 1 : Math.max(rows[i + 1][j], rows[i][j + 1])
  }
  const inA = new Set()
  const inB = new Set()
  for (let i = 0, j = 0; i < a.length && j < b.length; ) {
    if (a[i] === b[j]) {
      inA.add(i++)
      inB.add(j++)
    } else if (rows[i + 1][j] >= rows[i][j + 1]) i++
    else j++
  }
  return [inA, inB]
}
