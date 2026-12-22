import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { nextOf, viewOf } from '../src/view.mjs'
import { commit, git, gitHub, linesOf, manyRepos, newFolder, newRepo, newTask, openSession, pull, write } from './helpers.mjs'

test('shows the work of every task, from the original folder and from any of them', async () => {
  const folder = manyRepos('api', 'web')
  const [one, two] = [newTask(folder, 'login', ['api', 'web']), newTask(folder, 'export', ['api', 'web'])]
  commit(join(one, 'api'), { 'login.js': 'x\n' }, 'Add the login')
  write(join(one, 'web'), 'form.js', 'x\n')
  write(join(two, 'web'), 'export.js', 'x\n')
  const expected = [['api login task login.js in task', 'web login task form.js in task'], ['web export task export.js in task']]
  const original = await openSession(folder).look()
  assert.deepEqual(linesOf(original).sort(), expected)
  assert.deepEqual(original.changes.map(({ isHere }) => isHere), [false, false])
  const fromTask = await openSession(one).look()
  assert.deepEqual(linesOf(fromTask).sort(), expected)
  assert.deepEqual(fromTask.changes.map(({ id, isHere }) => [id, isHere]).filter(([, isHere]) => isHere).length, 1)
  assert.deepEqual(fromTask.changes.find(({ isHere }) => isHere).untouched, [])
  assert.deepEqual(fromTask.changes.find(({ isHere }) => !isHere).untouched, ['api'])
})

test('in a folder that Orca knows nothing about, the same branch name holds a change together', async () => {
  const folder = manyRepos('api', 'web', 'docs')
  for (const name of ['api', 'web']) {
    git(join(folder, name), 'switch', '-qc', 'login')
    write(join(folder, name), 'login.js', 'x\n')
  }
  write(join(folder, 'docs'), 'loose.md', 'x\n')
  const found = await openSession(folder).look()
  assert.deepEqual(linesOf(found), [['api login name login.js in original', 'web login name login.js in original']])
  assert.deepEqual(found.notOnABranch.map(({ repo, branch }) => [repo, branch]), [['docs', 'main']])
  assert.equal(found.changes[0].isGuess, true)
})

test("a repository that Git can't read isn't one without changes", async () => {
  const folder = manyRepos('api', 'web')
  rmSync(join(folder, 'web/.git/HEAD'))
  const { quiet, problems } = viewOf(await openSession(folder).look())
  assert.deepEqual([quiet, problems], [['api'], ["Git can't read web. Run git status in it to see why."]])
})

test('a repository can have all of its files in worktrees', async () => {
  const folder = manyRepos('web')
  const api = join(folder, 'api')
  git(folder, 'clone', '-q', '--bare', newRepo(join(newFolder(), 'api')), join(api, '.bare'))
  write(api, '.git', 'gitdir: ./.bare\n')
  git(api, 'config', 'user.name', 'Test')
  git(api, 'config', 'user.email', 'test@example.com')
  for (const name of ['login', 'export']) git(api, 'worktree', 'add', '-qb', name, join(api, name), 'main')
  commit(join(api, 'login'), { 'login.js': 'x\n' })
  write(join(api, 'export'), 'export.js', 'x\n')
  const session = openSession(folder)
  const found = await session.look()
  assert.deepEqual([linesOf(found).sort(), viewOf(found).problems], [[['api export name export.js in worktree'], ['api login name login.js in worktree']], []])
  git(api, 'worktree', 'remove', join(api, 'login'))
  assert.deepEqual(linesOf(await session.look()).sort(), [['api export name export.js in worktree'], ['api login name login.js']])
})

test('asks GitHub again sooner while something is moving there', async () => {
  const folder = manyRepos('api', 'web')
  git(join(folder, 'api'), 'switch', '-qc', 'login')
  const head = commit(join(folder, 'api'), { 'login.js': 'x\n' })
  const session = openSession(folder)
  const nextNow = async () => nextOf((await session.look()).changes[0]).title
  // The first answer takes a moment, and that's something else than no answer.
  assert.equal(await nextNow(), 'Asking GitHub about api')
  await session.askGitHub({ now: 1000 })
  assert.equal(await nextNow(), 'No word from GitHub about api')
  const answer = (state) => (session.others.ask = gitHub({ 'example/api': [pull({ branch: 'login', head, checks: { state, failed: [] } })], 'example/web': [] }))
  const asks = async (...times) => {
    const asked = []
    for (const now of times) if (await session.askGitHub({ now })) asked.push(now)
    return asked
  }
  answer('waiting')
  assert.deepEqual(await asks(100_000, 110_000, 121_000), [100_000, 121_000])
  answer('running')
  assert.deepEqual(await asks(142_000, 163_000), [142_000, 163_000])
  answer('passed')
  assert.deepEqual(await asks(184_000, 205_000, 245_000), [184_000, 245_000])
})

test('only reads again what changed, and always notices a branch', async () => {
  const folder = manyRepos('api', 'web')
  const [api, web] = ['api', 'web'].map((name) => join(folder, name))
  const session = openSession(folder)
  await session.look()
  write(api, 'loose.js', 'x\n')
  write(web, 'loose.js', 'x\n')
  assert.equal(session.touch(join(api, 'loose.js')), true)
  assert.equal(session.touch(join(folder, 'notes.txt')), false)
  assert.deepEqual((await session.look({ isWatched: true })).notOnABranch.map(({ repo }) => repo), ['api'])
  // Nobody said anything about this one.
  git(web, 'switch', '-qc', 'login')
  const found = await session.look({ isWatched: true })
  assert.deepEqual([found.notOnABranch.map(({ repo }) => repo), linesOf(found)], [['api'], [['web login name loose.js in original']]])
  const task = newTask(folder, 'export', ['api'])
  write(join(task, 'api'), 'export.js', 'x\n')
  assert.equal((await session.look({ isWatched: true })).changes.length, 2)
})

test('still knows every branch after Git put them all in one file', async () => {
  const folder = manyRepos('api', 'web')
  const api = join(folder, 'api')
  git(api, 'switch', '-qc', 'login')
  commit(api, { 'login.js': 'x\n' })
  const session = openSession(folder)
  const before = linesOf(await session.look())
  git(api, 'pack-refs', '--all')
  const found = await session.look({ isWatched: true })
  assert.deepEqual([linesOf(found), viewOf(found).problems], [before, []])
})
