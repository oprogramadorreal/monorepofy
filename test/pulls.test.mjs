import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { describe } from '../src/descriptions.mjs'
import { nextOf, viewOf } from '../src/view.mjs'
import { commit, git, gitHub, linesOf, manyRepos, newTask, openSession, pull, push, write } from './helpers.mjs'

test('a change outlives its task folder and its branches', async () => {
  const folder = manyRepos('api', 'web')
  const task = newTask(folder, 'login', ['api', 'web'], { id: 'abc' })
  const heads = Object.fromEntries(['api', 'web'].map((name) => [name, commit(join(task, name), { 'login.js': 'x\n' })]))
  const checkouts = new Map(['api', 'web'].map((name) => [name, { branch: 'login', isLoose: false }]))
  await describe({ title: 'Add a login', repositories: [{ name: 'api' }, { name: 'web', after: ['api'] }] }, { folder, task: 'task:abc', by: 'Claude', checkouts })
  const main = git(join(folder, 'api'), 'rev-parse', 'main')
  const pulls = {
    'example/api': [pull({ number: 3, branch: 'login', head: heads.api, baseHead: main })],
    'example/web': [pull({ number: 4, branch: 'login', head: heads.web, baseHead: main, from: 'example/web' })]
  }
  // As Orca does when somebody deletes the workspace, and as people do after a while.
  for (const name of ['api', 'web']) git(join(folder, name), 'worktree', 'remove', join(task, name))
  git(join(folder, 'web'), 'branch', '-qD', 'login')
  rmSync(task, { recursive: true })
  const session = openSession(folder, pulls)
  await session.look()
  await session.askGitHub()
  const { changes: [change, ...others] } = session.found
  assert.deepEqual(others, [])
  assert.equal(change.title, 'Add a login')
  assert.deepEqual(change.parts.map(({ repo, how, pull: { number }, isAway, step, files }) => [repo, how, number, isAway, step, files.length]), [['api', 'described', 3, false, 1, 1], ['web', 'described', 4, true, 2, 1]])
})

test("a pull request from somebody's own copy is theirs, and one from a stranger's isn't", async () => {
  const folder = manyRepos('api', 'web')
  const api = join(folder, 'api')
  git(api, 'remote', 'set-url', 'origin', 'git@github.com:me/api.git')
  git(api, 'remote', 'add', 'upstream', 'https://github.com/example/api.git')
  git(api, 'switch', '-qc', 'login')
  const head = commit(api, { 'login.js': 'x\n' })
  // It has another name on the remote.
  push(api, 'login', 'me/login')
  git(api, 'config', 'branch.login.remote', 'origin')
  git(api, 'config', 'branch.login.merge', 'refs/heads/me/login')
  const mine = pull({ number: 5, branch: 'me/login', head, baseHead: git(api, 'rev-parse', 'main'), from: 'me/api' })
  const theirs = pull({ number: 6, branch: 'me/login', head: 'f'.repeat(40), from: 'stranger/api' })
  let asked
  const session = openSession(folder, { 'example/api': [theirs, mine], 'me/api': [], 'example/web': [] })
  const { ask } = session.others
  session.others.ask = (wanted) => ask((asked = wanted))
  await session.look()
  await session.askGitHub()
  assert.deepEqual(asked.find(({ slug }) => slug === 'example/api').branches, ['login', 'main', 'me/login'])
  assert.deepEqual(session.found.changes[0].parts.map(({ pull }) => pull?.number), [5])
})

test('a pull request belongs to the branch that it comes from, and not to another one with the same name', async () => {
  const folder = manyRepos('api', 'web')
  const api = join(folder, 'api')
  const start = git(api, 'rev-parse', 'main')
  git(api, 'remote', 'set-url', 'origin', 'https://github.com/me/api.git')
  git(api, 'remote', 'add', 'upstream', 'https://github.com/example/api.git')
  git(api, 'switch', '-qc', 'topic')
  const head = commit(api, { 'mine.js': 'x\n' })
  const mine = pull({ number: 12, branch: 'topic', head, baseHead: start, from: 'me/api' })
  const theirs = pull({ number: 13, branch: 'topic', head: 'f'.repeat(40), from: 'example/api', updatedAt: 2000, isOwn: false })
  const numbersWith = async (...pulls) => {
    const session = openSession(folder, { 'me/api': [], 'example/api': pulls, 'example/web': [] })
    await session.look()
    await session.askGitHub()
    const { changes } = session.found
    assert.equal(new Set(changes.flatMap(({ parts }) => parts.map(({ id }) => id))).size, changes.length)
    return changes.map(({ parts }) => parts.map(({ pull: found }) => found?.number))
  }
  assert.deepEqual(await numbersWith(theirs, mine), [[12]])
  assert.deepEqual(await numbersWith(theirs), [[undefined]])
  push(api, 'topic')
  assert.deepEqual(await numbersWith(theirs, mine), [[12]])
  // What the person has open is theirs too, but it's something else.
  assert.deepEqual(await numbersWith({ ...theirs, isOwn: true }, mine), [[12], [13]])
  // Nobody here knows about this remote, except that it has the same commit.
  git(api, 'update-ref', '-d', 'refs/remotes/origin/topic')
  assert.deepEqual(await numbersWith({ ...theirs, head }), [[13]])
})

test('what goes from one shared branch into another is a change of its own', async () => {
  const folder = manyRepos('api', 'web')
  const api = join(folder, 'api')
  const start = git(api, 'rev-parse', 'main')
  git(api, 'switch', '-qc', 'develop')
  const head = commit(api, { 'next.js': 'x\n' })
  push(api, 'develop')
  const release = pull({ number: 4, title: 'Release 2', branch: 'develop', head, baseHead: start, isOwn: false })
  const session = openSession(folder, { 'example/api': [release], 'example/web': [] })
  await session.look()
  await session.askGitHub()
  const lines = async () => {
    const { changes: [change], loose } = viewOf(await session.look(), { open: { id: session.found.changes[0]?.id } })
    return [change?.title, change?.next.title, linesOf(session.found), loose.map(({ repo, text }) => `${repo}: ${text}`)]
  }
  assert.deepEqual(await lines(), ['Release 2', 'api #4 is ready to merge', [['api develop name next.js']], []])
  assert.equal(viewOf(session.found, { open: { id: session.found.changes[0].id } }).detail.parts[0].where, 'On GitHub')
  // What isn't pushed is still only here, also after somebody went to another branch.
  commit(api, { 'later.js': 'x\n' })
  const both = ['Release 2', "Not everything here is in api #4", [['api develop name next.js']], ['api: 1 commit on develop']]
  assert.deepEqual(await lines(), both)
  git(api, 'switch', '-q', 'main')
  assert.deepEqual(await lines(), both)
  // Here, people can call it something else. A branch for something new only starts there, and says nothing about it.
  git(api, 'branch', '-m', 'develop', 'dev')
  git(api, 'branch', '-q', '-u', 'origin/develop', 'dev')
  assert.deepEqual(await lines(), [...both.slice(0, 3), ['api: 1 commit on dev']])
  git(api, 'branch', '-m', 'dev', 'next')
  const own = openSession(folder, { 'example/api': [{ ...release, isOwn: true }], 'example/web': [] })
  await own.look()
  await own.askGitHub()
  assert.deepEqual(own.found.changes.map((change) => nextOf(change).title).sort(), ['Open a pull request for api', 'api #4 is ready to merge'])
})

test("the main branch of somebody's own copy can have a pull request", async () => {
  const folder = manyRepos('api', 'web')
  const api = join(folder, 'api')
  const start = git(api, 'rev-parse', 'main')
  git(api, 'remote', 'set-url', 'origin', 'https://github.com/me/api.git')
  git(api, 'remote', 'add', 'upstream', 'https://github.com/example/api.git')
  git(api, 'update-ref', 'refs/remotes/upstream/main', start)
  const head = commit(api, { 'fix.js': 'x\n' })
  push(api, 'main')
  const session = openSession(folder, { 'me/api': [], 'example/api': [pull({ number: 8, branch: 'main', head, baseHead: start, from: 'me/api' })], 'example/web': [] })
  await session.look()
  await session.askGitHub()
  assert.deepEqual([linesOf(session.found), session.found.notOnABranch], [[['api main name fix.js']], []])
})

test('a branch can have a pull request into each of several others', async () => {
  const folder = manyRepos('api', 'web')
  const api = join(folder, 'api')
  git(api, 'switch', '-qc', 'fix')
  const head = commit(api, { 'fix.js': 'x\n' })
  const [first, second] = ['main', 'release'].map((into, index) => pull({ number: index + 1, branch: 'fix', head, into }))
  const away = ['main', 'release'].map((into, index) => pull({ number: index + 5, branch: 'other', head: 'f'.repeat(40), into, from: 'example/web' }))
  const session = openSession(folder, { 'example/api': [first, second, pull({ number: 3, branch: 'fix', head, state: 'closed' })], 'example/web': away })
  await session.look()
  await session.askGitHub()
  const parts = session.found.changes.flatMap((change) => change.parts)
  assert.deepEqual(parts.map(({ repo, pull: { number }, otherPulls }) => [repo, number, otherPulls.map((other) => other.number)]), [['api', 1, [2]], ['web', 5, [6]]])
})

test('knows what is not pushed, and what somebody else pushed', async () => {
  const folder = manyRepos('api', 'web')
  const api = join(folder, 'api')
  git(api, 'switch', '-qc', 'login')
  commit(api, { 'login.js': '1\n' })
  push(api, 'login')
  const pushed = git(api, 'rev-parse', 'HEAD')
  commit(api, { 'login.js': '2\n' })
  const session = openSession(folder, { 'example/api': [pull({ branch: 'login', head: pushed, baseHead: git(api, 'rev-parse', 'main') })], 'example/web': [] })
  const part = async (at) => {
    await session.look({ now: at })
    await session.askGitHub({ now: at })
    const { notPushed, notInPull, onlyInPull } = session.found.changes[0].parts[0]
    return { notPushed, notInPull, onlyInPull }
  }
  assert.deepEqual(await part(1e6), { notPushed: 1, notInPull: 1, onlyInPull: 0 })
  // From another computer, so this one doesn't even have the commit.
  session.others.ask = gitHub({ 'example/api': [pull({ branch: 'login', head: 'f'.repeat(40) })], 'example/web': [] })
  assert.deepEqual(await part(2e6), { notPushed: 1, notInPull: null, onlyInPull: null })
})

test('a merged pull request keeps showing what it changed, and does not count for new work with the same name', async () => {
  const folder = manyRepos('api', 'web')
  const api = join(folder, 'api')
  const start = git(api, 'rev-parse', 'main')
  git(api, 'switch', '-qc', 'login')
  const head = commit(api, { 'login.js': 'x\n' })
  // Merged, and somebody has pulled it already.
  git(api, 'switch', '-q', 'main')
  git(api, 'merge', '-q', '--no-ff', '-m', 'Merge it', 'login')
  push(api, 'main')
  const merged = pull({ state: 'merged', branch: 'login', head, baseHead: start, endedAt: 5 })
  const session = openSession(folder, { 'example/api': [merged], 'example/web': [] })
  await session.look()
  await session.askGitHub()
  assert.deepEqual(session.found.changes.map(({ isFinished, parts: [part] }) => [isFinished, part.isMerged, part.files.map(({ path }) => path)]), [[true, true, ['login.js']]])
  git(api, 'branch', '-qD', 'login')
  git(api, 'switch', '-qc', 'login')
  commit(api, { 'other.js': 'x\n' })
  await session.look()
  const isNew = () => assert.deepEqual(session.found.changes.map(({ isFinished, parts: [part] }) => [isFinished, part.pull, part.files.map(({ path }) => path)]), [[false, null, ['other.js']]])
  isNew()
  // Somewhere else, all work goes into develop first, and main has nothing of it yet.
  git(api, 'branch', '-qm', 'main', 'develop')
  git(api, 'branch', '-q', 'main', start)
  for (const branch of ['main', 'develop']) push(api, branch)
  await session.look()
  isNew()
})

test('goes on with a branch after its pull request was merged, and starts over with a new one', async () => {
  const folder = manyRepos('api', 'web')
  const api = join(folder, 'api')
  const start = git(api, 'rev-parse', 'main')
  git(api, 'switch', '-qc', 'login')
  const first = commit(api, { 'login.js': '1\n' })
  const head = commit(api, { 'login.js': '2\n' })
  const session = openSession(folder, { 'example/api': [pull({ state: 'merged', branch: 'login', head, baseHead: start })], 'example/web': [] })
  const isIts = async () => {
    await session.look()
    await session.askGitHub()
    const part = session.found.changes[0]?.parts[0]
    return [Boolean(part?.pull), part?.isMerged ?? null]
  }
  assert.deepEqual(await isIts(), [true, true])
  // More work on the same branch. It still belongs there, but it isn't merged.
  commit(api, { 'login.js': '3\n' })
  assert.deepEqual(await isIts(), [true, false])
  // Another computer pushed the rest.
  git(api, 'reset', '-q', '--hard', first)
  assert.deepEqual(await isIts(), [true, true])
  // A new branch with the old name, before anybody pulled the merge.
  git(api, 'switch', '-q', 'main')
  git(api, 'branch', '-qf', 'login', 'main')
  git(api, 'switch', '-q', 'login')
  write(api, 'new.js', 'x\n')
  assert.deepEqual(await isIts(), [false, false])
})
