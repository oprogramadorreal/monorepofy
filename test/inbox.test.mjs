import assert from 'node:assert/strict'
import { join } from 'node:path'
import test, { beforeEach } from 'node:test'
import { Inbox } from '../src/inbox.mjs'
import { home, read, remove, write } from './helpers.mjs'

const SAVED = '.monorepofy/reviews.json'
beforeEach(() => remove(join(home, SAVED)))

const asked = (repo, more = {}) => ({
  repo: `example/${repo}`, number: 1, title: `About ${repo}`, url: repo, author: 'ana', body: '', kind: 'asked', branch: `b-${repo}`, head: 'h', createdAt: 1, ...more, ask: { id: `ask ${repo}`, ids: [more.ask?.id ?? `ask ${repo}`], at: 1, by: 'ana', isOwn: false, ...more.ask }
})
const SECOND = 1000
const MINUTE = 60 * SECOND

/** An inbox with a clock that only moves when a test says so. */
function newInbox(world) {
  const told = []
  let changes = 0
  Object.assign(world, { now: world.now ?? 1_000_000 })
  const inbox = new Inbox({
    now: () => world.now, changed: () => changes++, ask: async () => (world.asks = (world.asks ?? 0) + 1, { login: 'marta', pulls: world.pulls ?? null, more: 0, problem: world.problem ?? null }),
    tell: async (news) => { if (world.isDeaf) throw new Error('No.'); told.push(news.title) }
  })
  const look = async (ms = 0) => {
    world.now += ms
    await inbox.look({ isUrgent: true })
    clearTimeout(inbox.timer)
  }
  return { inbox, told, look, changes: () => changes }
}

test('says once that a change waits, after the last of its pull requests came', async () => {
  const world = { pulls: [asked('api', { branch: 'stores' })] }
  const { told, look } = newInbox(world)
  await look()
  world.pulls = [...world.pulls, asked('web', { branch: 'stores' })]
  await look(40 * SECOND)
  await look(40 * SECOND)
  assert.deepEqual(told, [], 'somebody can still be opening more')
  await look(20 * SECOND)
  assert.deepEqual(told, ['ana asks for your review'])
  for (let i = 0; i < 5; i++) await look(2 * MINUTE)
  assert.equal(told.length, 1)
})

test('does not wait forever for somebody who keeps opening more', async () => {
  const world = { pulls: [] }
  const { told, look } = newInbox(world)
  for (let i = 0; i < 8 && !told.length; i++) {
    world.pulls = [...world.pulls, asked(`r${i}`, { branch: 'stores' })]
    await look(50 * SECOND)
  }
  assert.deepEqual([told.length, world.pulls.length], [1, 7])
})

test('says it again when somebody asks again, but not because Orca started again', async () => {
  const world = { pulls: [asked('api')] }
  const first = newInbox(world)
  await first.look()
  await first.look(MINUTE)
  assert.equal(first.told.length, 1)
  const second = newInbox(world)
  await second.look(MINUTE)
  await second.look(MINUTE)
  assert.equal(second.told.length, 0)
  world.pulls = [asked('api', { ask: { id: 'ask api again' } })]
  await second.look(MINUTE)
  await second.look(MINUTE)
  assert.equal(second.told.length, 1)
})

test('is quiet about what a whole team was asked, and what somebody took on themselves', async () => {
  const world = { pulls: [asked('api', { kind: 'team' }), asked('web', { kind: 'assigned', ask: { isOwn: true } })] }
  const { told, look } = newInbox(world)
  await look()
  await look(MINUTE)
  assert.deepEqual(told, [])
})

test('an assignment that was there all along is no news once the request is gone', async () => {
  const world = { pulls: [asked('api', { ask: { id: 'request', ids: ['assignment', 'request'] } })] }
  const { told, look } = newInbox(world)
  await look()
  await look(MINUTE)
  world.pulls = [asked('api', { kind: 'assigned', ask: { id: 'assignment', ids: ['assignment', 'request'] } })]
  await look(MINUTE)
  await look(MINUTE)
  assert.equal(told.length, 1)
})

test('says nothing about what somebody started to review already', async () => {
  const { inbox, told, look } = newInbox({ pulls: [asked('api'), asked('web')] })
  await look()
  await inbox.heard(inbox.changes().find(({ id }) => id === 'example/api#1').pulls)
  await look(MINUTE)
  assert.deepEqual(told, ['ana asks for your review'])
})

test('several new changes at once are one notification', async () => {
  const world = { pulls: ['api', 'web', 'docs'].map((repo) => asked(repo)) }
  const { told, look } = newInbox(world)
  await look()
  await look(MINUTE)
  assert.deepEqual(told, ['3 changes wait for your review'])
})

test('keeps what it knew when GitHub does not answer, and asks less often', async () => {
  const world = { pulls: [asked('api')] }
  const { inbox, look } = newInbox(world)
  await look()
  Object.assign(world, { pulls: null, problem: "GitHub didn't answer in time." })
  await look(MINUTE)
  assert.deepEqual([inbox.changes().length, inbox.problem], [1, "GitHub didn't answer in time."])
  const waits = []
  const { setTimeout: real } = globalThis
  globalThis.setTimeout = (work, ms) => (waits.push(ms / MINUTE), real(() => {}, 0))
  try {
    for (let i = 0; i < 6; i++) await look(MINUTE)
  } finally {
    globalThis.setTimeout = real
  }
  assert.deepEqual(waits, [4, 8, 16, 30, 30, 30])
  // An open panel looks every few seconds, and that isn't a reason to ask GitHub each time.
  const { asks } = world
  await inbox.look()
  assert.equal(world.asks, asks)
})

test('nobody knows of anything until GitHub answered', async () => {
  const { inbox, look } = newInbox({ problem: 'Not signed in.' })
  await look()
  assert.deepEqual([inbox.pulls, inbox.at, inbox.problem], [null, null, 'Not signed in.'])
})

test('tries again when Orca did not show it', async () => {
  const world = { pulls: [asked('api')], isDeaf: true }
  const { told, look } = newInbox(world)
  await look()
  await look(MINUTE)
  world.isDeaf = false
  await look(MINUTE)
  assert.deepEqual(told, ['ana asks for your review'])
})

test('remembers which commits an agent got, for each account, and survives a broken file', async () => {
  const { inbox, look } = newInbox({ pulls: [asked('api')] })
  await look()
  await inbox.remember('marta', inbox.changes()[0].pulls, 'Codex')
  const again = newInbox({ pulls: [] })
  await again.look()
  assert.deepEqual([...again.inbox.started()], [['example/api#1', { head: 'h', agent: 'Codex', at: 1_000_000 }]])
  assert.deepEqual(Object.keys(JSON.parse(read(home, SAVED)).accounts), ['marta'])
  for (const text of ['', 'null', '{"accounts":7}', '{"accounts":{"marta":{"told":[1],"started":[["x",null]]}}}']) {
    write(home, SAVED, text)
    const { inbox: other, look: lookAgain } = newInbox({ pulls: [] })
    await lookAgain()
    assert.equal(other.started().size, 0, text)
  }
})
