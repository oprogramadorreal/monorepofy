import assert from 'node:assert/strict'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { outlineOf, patchFor } from '../src/review.mjs'
import { looseChange } from '../src/view.mjs'
import { APP, commit, git, manyRepos, markOf, newTask, openSession, pull, push, saveRun, write } from './helpers.mjs'

/** A task with work in two repositories, and one session that looked at it. */
async function newReview(work, pulls = {}) {
  const folder = manyRepos('api', 'web')
  const root = newTask(folder, 'login', ['api', 'web'])
  const [api, web] = ['api', 'web'].map((name) => join(root, name))
  const heads = work({ api, web })
  const session = openSession(root, typeof pulls === 'function' ? pulls({ heads, base: git(api, 'rev-parse', 'main') }) : pulls)
  await session.look()
  await session.askGitHub()
  const [change] = session.found.changes
  const outline = (view, more) => outlineOf(change, { view, session, ...more })
  const patch = (view, repo, group, path, more = {}) => patchFor(change, { view, part: change.parts.find((part) => part.repo === repo).id, group, path, ...more }, session)
  return { api, web, session, change, outline, patch }
}
const listOf = ({ view, parts }) => ({ view, ...Object.fromEntries(parts.map(({ repo, groups }) => [repo, groups.map(({ id, title, files }) => [title || id, files.map(({ path, status }) => `${path} ${status}`)])])) })
const added = ({ text }) => text.split('\n').filter((line) => /^\+(?!\+\+)/.test(line)).map((line) => line.slice(1))

test('shows a change in every repository, as a whole and by how far it got', async () => {
  const { outline, patch } = await newReview(({ api, web }) => {
    commit(api, { 'app.js': APP.replace('one', 'committed'), 'src/login.js': 'x\n' }, 'Add the login')
    write(api, 'app.js', APP.replace('one', 'staged'))
    git(api, 'add', 'app.js')
    write(api, 'app.js', APP.replace('one', 'on disk'))
    write(api, 'src/new.js', 'y\n')
    write(web, 'package-lock.json', '{}\n')
  })
  const all = await outline('all')
  assert.deepEqual(all.views.map(({ id }) => id), ['all', 'committed', 'loose'])
  assert.deepEqual(listOf(all), { view: 'all', api: [['all', ['app.js changed', 'src/login.js added', 'src/new.js new']]], web: [['all', ['package-lock.json new']]] })
  assert.deepEqual(all.parts[0].commits.map(({ title }) => title), ['Add the login'])
  assert.deepEqual(all.parts.flatMap(({ groups }) => groups[0].files).map(({ isLoose, isFolded }) => [isLoose, isFolded]), [[true, false], [false, false], [true, false], [true, true]])
  // A repository without anything in a view isn't in it.
  assert.deepEqual(listOf(await outline('committed')), { view: 'committed', api: [['committed', ['app.js changed', 'src/login.js added']]] })
  assert.deepEqual(listOf(await outline('loose')), { view: 'loose', api: [['Staged', ['app.js changed']], ['Not staged', ['app.js changed', 'src/new.js new']]], web: [['unstaged', ['package-lock.json new']]] })
  assert.deepEqual(added(await patch('all', 'api', 'all', 'app.js')), ['on disk'])
  assert.deepEqual(added(await patch('committed', 'api', 'committed', 'app.js')), ['committed'])
  assert.deepEqual(added(await patch('loose', 'api', 'staged', 'app.js')), ['staged'])
  assert.deepEqual(added(await patch('loose', 'api', 'unstaged', 'app.js')), ['on disk'])
  assert.equal((await patch('all', 'api', 'all', 'app.js', { isWhole: true })).text.split('\n').filter((line) => /^ /.test(line)).length, 9)
})

test('only gives what is in the list', async () => {
  const { patch } = await newReview(({ api }) => void write(api, 'login.js', 'x\n'))
  for (const path of ['README.md', '../web/app.js', 'app.js', join(process.env.HOME, 'secret')]) await assert.rejects(patch('all', 'api', 'all', path), /isn't part of the change/)
  await assert.rejects(patch('all', 'api', 'pull', 'login.js'), /isn't part of the change/)
})

test('shows a file with conflicts against the branch, and not both sides at once', async () => {
  const { outline, patch, change } = await newReview(({ api }) => {
    const main = commit(join(api), { 'app.js': APP.replace('one', 'mine') })
    git(api, 'switch', '-qc', 'theirs', `${main}~1`)
    commit(api, { 'app.js': APP.replace('one', 'theirs'), 'other.js': 'x\n' })
    git(api, 'switch', '-q', 'login')
    assert.throws(() => git(api, 'merge', 'theirs'))
  })
  assert.equal(change.parts[0].busy, 'merge')
  assert.deepEqual(listOf(await outline('loose')), { view: 'loose', api: [['With conflicts', ['app.js changed']], ['Staged', ['other.js added']]] })
  const { files: [file] } = (await outline('loose')).parts[0].groups[0]
  assert.equal(file.note, 'conflict')
  const { text } = await patch('loose', 'api', 'conflicts', 'app.js')
  assert.match(text, /^@@ -1,4 \+1,8 @@$/m)
  assert.deepEqual(added({ text }), ['<<<<<<< HEAD', '=======', 'theirs', '>>>>>>> theirs'])
})

test('shows what a pull request has, when this computer has it too', async () => {
  const { outline, patch } = await newReview(({ api, web }) => {
    const pushed = commit(api, { 'app.js': APP.replace('one', 'pushed') })
    push(api, 'login')
    commit(api, { 'app.js': APP.replace('one', 'later') })
    commit(web, { 'form.js': 'x\n' })
    return { pushed }
  }, ({ heads: { pushed }, base }) => ({
    // Main has more on GitHub by now, and nobody fetched that.
    'example/api': [pull({ branch: 'login', head: pushed, baseHead: 'f'.repeat(40) })],
    // Somebody else pushed this from another computer.
    'example/web': [pull({ number: 2, branch: 'login', head: 'c'.repeat(40), baseHead: base, from: 'example/web' })]
  }))
  const { view, parts: [api, web] } = await outline('pull')
  assert.deepEqual([view, api.groups[0].files.map(({ path }) => path), web.groups], ['pull', ['app.js'], []])
  assert.match(web.problem, /doesn't have the commits of #2 yet/)
  assert.deepEqual(added(await patch('pull', 'api', 'pull', 'app.js')), ['pushed'])
})

test("says where to look when a pull request isn't on this computer at all", async () => {
  const folder = manyRepos('api', 'web')
  const session = openSession(folder, { 'example/api': [pull({ number: 9, branch: 'elsewhere', head: 'f'.repeat(40) })], 'example/web': [] })
  await session.look()
  await session.askGitHub()
  const { parts: [part] } = await outlineOf(session.found.changes[0], { view: 'all', session })
  assert.deepEqual([part.groups, part.notes[0].text], [[], '1 file on GitHub, +1 −0'])
  assert.match(part.problem, /doesn't have the commits of #9 yet/)
})

test('a view that is gone becomes the one with everything', async () => {
  const { outline } = await newReview(({ api }) => void commit(api, { 'login.js': 'x\n' }))
  const { view, views } = await outline('loose')
  assert.deepEqual([view, views.length], ['all', 1])
})

test('files of the same folder stay together', async () => {
  const { outline } = await newReview(({ api }) => {
    for (const path of ['src/z.js', 'src/a/deep.js', 'src/a.js', 'z.js']) write(api, path, 'x\n')
  })
  assert.deepEqual((await outline('all')).parts[0].groups[0].files.map(({ path }) => path), ['z.js', 'src/a.js', 'src/z.js', 'src/a/deep.js'])
})

test('leaves out what was there before the task, and shows that by itself', async () => {
  const { api, session, outline } = await newReview(({ api: folder }) => {
    write(folder, 'notes.txt', 'mine\n')
    saveRun({ workspace: dirname(folder), start: { repos: { api: { head: git(folder, 'rev-parse', 'HEAD'), branch: 'login', changes: { 'notes.txt': markOf('mine\n') } } } } })
    write(folder, 'login.js', 'x\n')
  })
  assert.deepEqual(listOf(await outline('all')), { view: 'all', api: [['all', ['login.js new']]] })
  assert.deepEqual(listOf(await outline('loose')), { view: 'loose', api: [['unstaged', ['login.js new']]] })
  const theirs = looseChange(session.found.notOnABranch[0], dirname(api))
  assert.deepEqual(listOf(await outlineOf(theirs, { view: 'loose', session })), { view: 'loose', api: [['unstaged', ['notes.txt new']]] })
  assert.deepEqual(added(await patchFor(theirs, { view: 'all', part: theirs.parts[0].id, group: 'all', path: 'notes.txt' }, session)), ['mine'])
  // Once somebody changes it, nobody knows anymore whose it is, so it's part of the work again.
  write(api, 'notes.txt', 'ours\n')
  assert.deepEqual((await session.look()).changes[0].parts[0].files.map(({ path }) => path), ['login.js', 'notes.txt'])
})
