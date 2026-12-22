import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'
import { describe } from '../src/descriptions.mjs'
import { nextOf } from '../src/view.mjs'
import { commit, git, gitHub, linesOf, manyRepos, newFolder, newRepo, openSession, pull, push } from './helpers.mjs'

const DAY_MS = 24 * 60 * 60_000

test('old branches are only counted, unless somebody named them or they have an open pull request', async () => {
  const folder = manyRepos('api', 'web')
  const api = join(folder, 'api')
  for (const name of ['old', 'open', 'fresh']) {
    git(api, 'switch', '-qc', name, 'main')
    commit(api, { [`${name}.js`]: 'x\n' })
  }
  git(api, 'switch', '-q', 'main')
  const later = Date.now() + 40 * DAY_MS
  const session = openSession(folder, { 'example/api': [pull({ branch: 'open', head: git(api, 'rev-parse', 'open'), baseHead: git(api, 'rev-parse', 'main') })], 'example/web': [] })
  await session.look()
  await session.askGitHub()
  assert.deepEqual(linesOf(session.found).flat().length, 3)
  const found = await session.sum(later)
  assert.deepEqual(linesOf(found), [['api open name open.js']])
  assert.deepEqual(found.older.map(({ branch }) => branch), ['fresh', 'old'])
})

test('what somebody named a long time ago is no question for GitHub anymore', async () => {
  const folder = manyRepos('api', 'web')
  const now = Date.now()
  const describeOn = (branch, days) => describe({ title: branch, repositories: [{ name: 'api' }] }, { folder, task: `task:${branch}`, by: 'Claude', checkouts: new Map([['api', { branch, isLoose: false }]]), now: now - days * DAY_MS })
  let asked
  const session = openSession(folder, {}, { ask: async (wanted) => gitHub({})((asked = wanted)) })
  const askedAbout = async () => {
    await session.look()
    await session.askGitHub({ isUrgent: true, now })
    return asked.find(({ slug }) => slug === 'example/api').branches
  }
  for (const [branch, days] of [['new', 1], ['older', 29], ['old', 31]]) await describeOn(branch, days)
  assert.deepEqual(await askedAbout(), ['new', 'older'])
  // One question can't have everything in it that somebody does in a busy month.
  for (let index = 0; index < 39; index++) await describeOn(`newer-${index}`, 0)
  const branches = await askedAbout()
  assert.deepEqual([branches.length, branches.includes('new'), branches.includes('older')], [40, true, false])
})

test('shows what a pull request changes as soon as its commits are here', async () => {
  const folder = manyRepos('api', 'web')
  const api = join(folder, 'api')
  const elsewhere = newRepo(join(newFolder(), 'api'))
  git(elsewhere, 'switch', '-qc', 'login')
  const head = commit(elsewhere, { 'login.js': 'x\n' })
  const session = openSession(folder, { 'example/api': [pull({ branch: 'login', head, baseHead: git(api, 'rev-parse', 'main') })], 'example/web': [] })
  await session.look()
  await session.askGitHub()
  assert.deepEqual(linesOf(session.found), [['api login name ']])
  git(api, 'fetch', '-q', elsewhere, 'login')
  session.touch(join(api, '.git', 'FETCH_HEAD'))
  assert.deepEqual(linesOf(await session.look({ isWatched: true })), [['api login name login.js']])
})

test('asks GitHub again after a push, but not every time', async () => {
  const folder = manyRepos('api', 'web')
  const api = join(folder, 'api')
  git(api, 'switch', '-qc', 'login')
  commit(api, { 'login.js': 'x\n' })
  let times = 0
  const session = openSession(folder, {}, { ask: async (wanted) => (times++, gitHub({})(wanted)) })
  await session.look()
  const at = Date.now()
  assert.equal(await session.askGitHub({ now: at }), true)
  assert.equal(await session.askGitHub({ now: at + 1000 }), false)
  push(api, 'login')
  assert.equal(await session.askGitHub({ now: at + 2000 }), true)
  assert.equal(await session.askGitHub({ now: at + 3000 }), false)
  assert.equal(await session.askGitHub({ now: at + 3000, isUrgent: true }), true)
  assert.equal(await session.askGitHub({ now: at + 70_000 }), true)
  assert.equal(times, 4)
})

test('keeps what GitHub said before when it does not answer, but nothing is ready because of that', async () => {
  const folder = manyRepos('api', 'web')
  const api = join(folder, 'api')
  git(api, 'switch', '-qc', 'login')
  const head = commit(api, { 'login.js': 'x\n' })
  const session = openSession(folder, { 'example/api': [pull({ branch: 'login', head, baseHead: git(api, 'rev-parse', 'main') })], 'example/web': [] })
  const { ask } = session.others
  const next = () => nextOf(session.found.changes[0]).title
  await session.look()
  await session.askGitHub()
  assert.equal(next(), 'api #1 is ready to merge')
  session.others.ask = async () => ({ repos: new Map(), missing: [], problem: "GitHub didn't answer in time." })
  await session.askGitHub({ isUrgent: true })
  assert.equal(session.found.changes[0].parts[0].pull.number, 1)
  assert.equal(session.found.github.problem, "GitHub didn't answer in time.")
  assert.equal(next(), 'No word from GitHub about api #1')
  // Somebody can have made one of them public in the meantime.
  assert.equal(session.found.visibility.get('example/api'), undefined)
  // It answers for one of them.
  session.others.ask = async (wanted) => ({ ...(await ask(wanted.filter(({ slug }) => slug === 'example/api'))), problem: "GitHub couldn't answer everything." })
  await session.askGitHub({ isUrgent: true })
  assert.equal(next(), 'api #1 is ready to merge')
  assert.deepEqual([...session.found.visibility], [['example/api', 'private']])
  session.others.ask = async () => { throw new Error('It speaks another language now.') }
  await session.askGitHub({ isUrgent: true })
  assert.equal(session.found.changes[0].parts[0].pull.number, 1)
  assert.equal(session.found.github.problem, "Couldn't read what GitHub answered. It speaks another language now.")
})
