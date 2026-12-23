import assert from 'node:assert/strict'
import { cpSync, mkdirSync, renameSync, symlinkSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import test from 'node:test'
import { filesBetween, looseFiles, lookAt, patchOf, reposIn, startOf, startOfPull, tipsOf, workOn } from '../src/git.mjs'
import { APP, asSeen, commit, git, newFeature, newFolder, newRepo, push, seen, write } from './helpers.mjs'

test('follows a renamed file', async () => {
  const { folder, base } = newFeature()
  git(folder, 'mv', 'app.js', 'main.js')
  commit(folder, { 'main.js': APP.replace('one', 'ONE') })
  const { look, work } = await seen(folder, base)
  assert.deepEqual(work.files.map(({ path, from, status }) => [path, from, status]), [['main.js', 'app.js', 'R']])
  const { text } = await patchOf(look, { from: base, to: work.head }, work.files[0])
  assert.match(text, /^-one$/m)
  assert.match(text, /^\+ONE$/m)
})

test('gives the patch of a file for each way to look at it', async () => {
  const { folder, base } = newFeature()
  const head = commit(folder, { 'app.js': APP.replace('one', 'committed') })
  write(folder, 'app.js', APP.replace('one', 'staged'))
  git(folder, 'add', 'app.js')
  write(folder, 'app.js', APP.replace('one', 'on disk'))
  const file = { path: 'app.js', from: null }
  const added = async (range) => (await patchOf(asSeen(folder), range, file)).text.match(/^\+(?!\+)(.*)$/m)[1]
  assert.equal(await added({ from: base, to: head }), 'committed')
  assert.equal(await added({ from: head, to: 'index' }), 'staged')
  assert.equal(await added({ from: 'index', to: null }), 'on disk')
  assert.equal(await added({ from: base, to: null }), 'on disk')
})

test('writes the patch of a new file by hand', async () => {
  const { folder, base } = newFeature()
  write(folder, 'new.js', 'a\nb')
  write(folder, 'empty.js', '')
  write(folder, 'image.png', Buffer.from([137, 80, 0, 1]))
  write(folder, 'large.txt', 'x'.repeat(1_100_000))
  const { files } = await seen(folder, base)
  const patch = (path) => patchOf(asSeen(folder), { from: base, to: null }, files[path])
  assert.equal((await patch('new.js')).text, '@@ -0,0 +1,2 @@\n+a\n+b\n\\ No newline at end of file\n')
  assert.deepEqual(await patch('empty.js'), { text: '' })
  assert.deepEqual(await patch('image.png'), { text: '', isBinary: true })
  assert.deepEqual(await patch('large.txt'), { text: '', isTooLarge: true })
  assert.deepEqual([files['image.png'].isBinary, files['large.txt'].isLarge], [true, true])
})

test('never reads what a link points to', async (t) => {
  const { folder, base } = newFeature()
  const secret = write(newFolder(), 'secret.txt', 'a password\n')
  try {
    symlinkSync(secret, join(folder, 'link'))
  } catch {
    return t.skip('Windows only lets some people make links.')
  }
  const { files } = await seen(folder, base)
  const { text } = await patchOf(asSeen(folder), { from: base, to: null }, files.link)
  assert.doesNotMatch(text, /a password/)
  assert.match(text, /secret\.txt/)
})

test('never reads through a folder that became a link', async (t) => {
  const { folder, base } = newFeature()
  commit(folder, { 'sub/known.txt': 'x\n' })
  write(folder, 'sub/known.txt', 'y\n')
  write(folder, 'sub/path.txt', 'mine\n')
  const elsewhere = newFolder()
  for (const name of ['known.txt', 'path.txt', 'more.txt']) write(elsewhere, name, 'a password\n')
  const listed = await seen(folder, base)
  const patches = async ({ work, look }) => {
    const found = await looseFiles(look)
    const range = { from: base, to: null }
    const all = await Promise.all([...work.files.map((file) => patchOf(look, range, file)), ...found.unstaged.map((file) => patchOf(look, { from: 'index', to: null }, file))])
    return JSON.stringify([work.files, found, all])
  }
  assert.match(await patches(listed), /\+mine/)
  renameSync(join(folder, 'sub'), join(newFolder(), 'sub'))
  try {
    // This kind works for everybody on Windows, and is a plain link everywhere else.
    symlinkSync(elsewhere, join(folder, 'sub'), 'junction')
  } catch {
    return t.skip('This computer makes no links.')
  }
  // Both for what was listed before that, and for what Git lists now. On Windows, it goes through this kind of link.
  const now = await seen(folder, base)
  const id = git(folder, 'hash-object', '--no-filters', join(elsewhere, 'path.txt'))
  for (const said of [await patches(listed), await patches(now)]) {
    assert.doesNotMatch(said, /a password/)
    assert.ok(!said.includes(id))
  }
  for (const { path, added, isLinked } of now.work.files) if (path.startsWith('sub/') && isLinked) assert.equal(added, 0)
})

test("never reads what's in another folder by now, whichever folder on the way there became a link", async (t) => {
  // One by one, everything from the repository itself up to where all projects are.
  for (const [index, levels] of [0, 1, 2].entries()) {
    const all = newFolder('all')
    const folder = join(all, 'work/shop/api')
    mkdirSync(join(all, 'work/shop'), { recursive: true })
    newRepo(folder)
    const base = git(folder, 'rev-parse', 'HEAD')
    commit(folder, { 'known.txt': 'x\n' })
    write(folder, 'known.txt', 'y\n')
    write(folder, 'notes.txt', 'mine\n')
    const listed = await seen(folder, base)
    const moved = resolve(folder, ...Array(levels).fill('..'))
    const elsewhere = newFolder()
    // It can even be a repository with the same files and commits.
    cpSync(folder, join(elsewhere, relative(moved, folder)), { recursive: true })
    for (const name of ['known.txt', 'notes.txt']) write(join(elsewhere, relative(moved, folder)), name, 'a password\n')
    renameSync(moved, join(newFolder(), 'before'))
    try {
      symlinkSync(elsewhere, moved, 'junction')
    } catch {
      return t.skip('This computer makes no links.')
    }
    const { look, work } = listed
    const patches = await Promise.all(work.files.map((file) => patchOf(look, { from: base, to: null }, file)))
    assert.deepEqual([index, patches.map(({ text, isMissing }) => [text, isMissing])], [index, work.files.map(() => ['', true])])
    assert.deepEqual([await looseFiles(look), await workOn(look, { base, head: look.head, isCheckedOut: true })], [null, null])
    // What's in the commits is still the same.
    assert.match((await patchOf(look, { from: base, to: look.head }, work.inCommits[0])).text, /\+x/)
    // Another look is about what's there now, because somebody can want it like that.
    assert.match((await patchOf((await seen(folder, base)).look, { from: base, to: null }, work.files[1])).text, /a password/)
  }
})

test('a branch starts at the closest of the branches that work goes into', async () => {
  const folder = newRepo(join(newFolder(), 'api'))
  git(folder, 'switch', '-qc', 'develop')
  const develop = commit(folder, { 'develop.js': 'x\n' })
  push(folder, 'develop')
  git(folder, 'switch', '-qc', 'feature')
  const head = commit(folder, { 'feature.js': 'x\n' })
  const look = await lookAt(folder)
  assert.equal(await startOf(folder, head, await tipsOf(look, ['main', 'develop', 'staging'])), develop)
  // Its pull request goes into main, so that's what a reviewer gets to see.
  const main = git(folder, 'rev-parse', 'main')
  const goes = (more) => startOfPull(look, head, { into: 'main', toRemotes: ['origin'], baseHead: main, head, isHere: true, commits: null, ...more })
  assert.deepEqual(await goes(), { base: main, starts: [main], isSure: true })
  // Without the newest commit there, it depends on what GitHub says.
  assert.deepEqual(await goes({ baseHead: null, commits: [head, develop] }), { base: main, starts: [main], isSure: true })
  assert.deepEqual(await goes({ baseHead: null, commits: [head] }), { base: develop, starts: [develop], isSure: true })
  assert.deepEqual(await goes({ baseHead: null, commits: [] }), { base: head, starts: [head], isSure: true })
  assert.deepEqual(await goes({ baseHead: null }), { base: main, starts: [main], isSure: false })
  assert.equal(await goes({ baseHead: null, into: 'release' }), null)
})

test('a repository without commits has only new files', async () => {
  const folder = newFolder('api')
  git(folder, 'init', '-qb', 'main')
  write(folder, 'app.js', 'x\n')
  const look = await lookAt(folder)
  const work = await workOn(look, { base: null, head: null, isCheckedOut: true })
  assert.deepEqual(work.files.map(({ path, added }) => [path, added]), [['app.js', 1]])
})

test("finds repositories three levels deep, but not inside others or in someone else's code", async () => {
  const folder = newFolder('shop')
  for (const path of ['web/.git/x', 'client/api/.git/x', 'a/b/c/.git/x', 'a/b/c/d/.git/x', 'node_modules/lib/.git/x', '.cache/lib/.git/x', 'web/inner/.git/x']) write(folder, path, '')
  assert.deepEqual(await reposIn(folder), ['a/b/c', 'client/api', 'web'])
})

test('says when it compares with a commit that nobody has', async () => {
  const { folder } = newFeature()
  assert.equal(await filesBetween(asSeen(folder), { from: 'a'.repeat(40), to: 'b'.repeat(40) }), null)
  assert.deepEqual(await patchOf(asSeen(folder), { from: 'a'.repeat(40), to: 'b'.repeat(40) }, { path: 'app.js', from: null }), { text: '', isMissing: true })
})
