import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'
import { commit, git, gitHub, linesOf, manyRepos, openSession, pull, push } from './helpers.mjs'

test('old branches are only counted, unless somebody named them or they have an open pull request', async () => {
  const folder = manyRepos('api', 'web')
  const api = join(folder, 'api')
  for (const name of ['old', 'open', 'fresh']) {
    git(api, 'switch', '-qc', name, 'main')
    commit(api, { [`${name}.js`]: 'x\n' })
  }
  git(api, 'switch', '-q', 'main')
  const later = Date.now() + 40 * 24 * 60 * 60_000
  const session = openSession(folder, { 'example/api': [pull({ branch: 'open', head: git(api, 'rev-parse', 'open'), baseHead: git(api, 'rev-parse', 'main') })], 'example/web': [] })
  await session.look()
  await session.askGitHub()
  assert.deepEqual(linesOf(session.found).flat().length, 3)
  const found = await session.sum(later)
  assert.deepEqual(linesOf(found), [['api open name open.js']])
  assert.deepEqual(found.older.map(({ branch }) => branch), ['fresh', 'old'])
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

test('keeps what GitHub said before when it does not answer', async () => {
  const folder = manyRepos('api', 'web')
  const api = join(folder, 'api')
  git(api, 'switch', '-qc', 'login')
  const head = commit(api, { 'login.js': 'x\n' })
  const session = openSession(folder, { 'example/api': [pull({ branch: 'login', head, baseHead: git(api, 'rev-parse', 'main') })], 'example/web': [] })
  await session.look()
  await session.askGitHub()
  session.others.ask = async () => ({ repos: new Map(), missing: [], problem: "GitHub didn't answer in time." })
  await session.askGitHub({ isUrgent: true })
  assert.equal(session.found.changes[0].parts[0].pull.number, 1)
  assert.equal(session.found.github.problem, "GitHub didn't answer in time.")
  session.others.ask = async () => { throw new Error('It speaks another language now.') }
  await session.askGitHub({ isUrgent: true })
  assert.equal(session.found.changes[0].parts[0].pull.number, 1)
  assert.equal(session.found.github.problem, "Couldn't read what GitHub answered. It speaks another language now.")
})
