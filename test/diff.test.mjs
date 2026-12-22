import assert from 'node:assert/strict'
import test from 'node:test'
import { compareWords, pairsIn, readPatch } from '../src/review/diff.mjs'
import { highlight, languageOf, mix } from '../src/review/highlight.mjs'

const PATCH = `diff --git a/app.js b/app.js
index 1..2 100644
--- a/app.js
+++ b/app.js
@@ -1,4 +1,4 @@ function start() {
 one
-const seller = find(id)
+const store = find(id)
 three
 four
@@ -10,2 +10,3 @@
 ten
+--- not a header
 eleven
\\ No newline at end of file
`

test('reads where every line was and is now', () => {
  const { hunks } = readPatch(PATCH)
  assert.deepEqual(hunks.map(({ title, oldStart, newStart }) => [title, oldStart, newStart]), [['function start() {', 1, 1], ['', 10, 10]])
  assert.deepEqual(hunks[0].lines.map((line) => [line.kind, line.old, line.new, line.text]), [
    [' ', 1, 1, 'one'], ['-', 2, null, 'const seller = find(id)'], ['+', null, 2, 'const store = find(id)'], [' ', 3, 3, 'three'], [' ', 4, 4, 'four']
  ])
  // A line of code can look like the start of a file.
  assert.deepEqual(hunks[1].lines.map((line) => [line.kind, line.new, line.text]), [[' ', 10, 'ten'], ['+', 11, '--- not a header'], [' ', 12, 'eleven']])
  assert.equal(hunks[1].lines.at(-1).hasNoEnd, true)
})

test('reads patches of new, empty and binary files, and of permissions', () => {
  assert.deepEqual(readPatch('@@ -0,0 +1,2 @@\n+a\n+b\n').hunks[0].lines.map(({ new: at }) => at), [1, 2])
  assert.deepEqual(readPatch('@@ -1 +1 @@\n-a\n+b\n').hunks[0].lines.length, 2)
  assert.deepEqual(readPatch(''), { hunks: [], notes: [], isBinary: false })
  assert.equal(readPatch('diff --git a/x.png b/x.png\nBinary files a/x.png and b/x.png differ\n').isBinary, true)
  assert.deepEqual(readPatch('diff --git a/x b/x\nold mode 100644\nnew mode 100755\n').notes, ['Its permissions changed.'])
})

test('says so when nobody can see what is different', () => {
  const notes = (removed, added) => readPatch(`@@ -1,2 +1,2 @@\n${removed}${added}`).notes
  assert.deepEqual(notes('-a\n-b\n', '+a\r\n+b\r\n'), ['Only its line endings changed.'])
  assert.deepEqual(notes('-a\n-b\n', '+a\r\n+c\r\n'), [])
  // This one has a sign of its own.
  assert.deepEqual(notes('-a\n-b\n\\ No newline at end of file\n', '+a\n+b\n'), [])
})

const changed = (parts) => parts.filter(({ isChanged }) => isChanged).map(({ text }) => text)

test('marks only the words that changed', () => {
  const [before, after] = compareWords('const seller = find(id)', 'const store = find(id)')
  assert.deepEqual([changed(before), changed(after)], [['seller'], ['store']])
  assert.equal(before.map(({ text }) => text).join(''), 'const seller = find(id)')
  const [removed, added] = compareWords('call(a, b)', 'call(a, b, c)')
  assert.deepEqual([changed(removed), changed(added)], [[], [', c']])
  // Two different lines. Marking nearly everything would only be noise.
  assert.equal(compareWords('return seller.name', 'if (!isReady) throw new Error()'), null)
  assert.equal(compareWords('x'.repeat(2000), 'y'), null)
})

test('pairs removed lines with the ones that took their place', () => {
  const { hunks: [{ lines }] } = readPatch('@@ -1,3 +1,3 @@\n a\n-b\n-c\n+d\n+e\n')
  assert.deepEqual([...pairsIn(lines)].map(({ same, removed, added }) => [same?.text ?? null, removed.length, added.length]), [['a', 0, 0], [null, 2, 2]])
})

const kinds = (text, path, inside) => {
  const { pieces, inside: next } = highlight(text, languageOf(path), inside)
  assert.equal(pieces.map((piece) => piece.text).join(''), text)
  return [pieces.filter(({ kind }) => kind).map((piece) => `${piece.kind} ${piece.text}`), next]
}

test('colors what it knows, and never loses a letter', () => {
  assert.deepEqual(kinds('const a = "x // y" // z', 'a.ts'), [['keyword const', 'string "x // y"', 'comment // z'], null])
  assert.deepEqual(kinds("don't return 42", 'a.js'), [['keyword return', 'number 42'], null])
  assert.deepEqual(kinds('a /* b', 'a.c'), [['comment /* b'], '*/'])
  assert.deepEqual(kinds('b */ return', 'a.c', '*/'), [['comment b */', 'keyword return'], null])
  assert.deepEqual(kinds('def f(): # x', 'a.py'), [['keyword def', 'comment # x'], null])
  assert.deepEqual(kinds('url: http://x/#y # z', 'a.yml'), [['comment # z'], null])
  assert.deepEqual(kinds('SELECT 1 -- x', 'a.sql'), [['keyword SELECT', 'number 1', 'comment -- x'], null])
  assert.deepEqual(kinds('anything "at" all', 'notes.unknown'), [[], null])
  assert.deepEqual(kinds('for-each is no keyword 👍', 'a.md'), [[], null])
})

test('puts colors and changed words together', () => {
  const { pieces } = highlight('const seller', languageOf('a.js'))
  assert.deepEqual(mix(pieces, [{ text: 'con', isChanged: false }, { text: 'st sel', isChanged: true }, { text: 'ler', isChanged: false }]), [
    { text: 'con', kind: 'keyword', isChanged: false }, { text: 'st', kind: 'keyword', isChanged: true }, { text: ' sel', kind: '', isChanged: true }, { text: 'ler', kind: '', isChanged: false }
  ])
})
