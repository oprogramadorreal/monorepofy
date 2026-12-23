import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { join } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { describe, descriptionsFor } from '../src/descriptions.mjs'
import { newFolder, write } from './helpers.mjs'

const on = (branch, more = {}) => ({ branch, isLoose: branch === 'main', ...more })
const context = (folder, more = {}) => ({ folder, task: null, by: 'Claude', checkouts: new Map([['api', on('rename')], ['web', on('rename')], ['docs', on('main')], ['shared', on(null)]]), ...more })
const refuses = (said, more, expected) => assert.rejects(describe(said, context(newFolder(), more)), (error) => {
  assert.equal(error.name, 'Problem')
  assert.match(error.message, expected)
  return true
})

test('two agents can each describe their own part', async () => {
  const folder = newFolder()
  const first = await describe({ title: ' Rename  the seller ', why: 'People say store.', repositories: [{ name: 'api', what: 'Renames the endpoints' }] }, context(folder, { chat: 'chat-1', now: 1 }))
  assert.match(first.id, /^rename-the-seller-[0-9a-f]{4}$/)
  await describe({ repositories: [{ name: 'api' }, { name: 'web', what: 'Uses the new endpoints', after: ['api'] }] }, context(folder, { by: 'Codex', chat: 'chat-2', now: 2 }))
  await describe({ title: 'Rename the seller', repositories: [{ name: 'api' }] }, context(folder, { by: 'Codex', now: 3 }))
  const [found, ...others] = descriptionsFor(folder)
  assert.deepEqual(others, [])
  assert.deepEqual(found, {
    id: first.id, project: folder, projectId: null, task: null, title: 'Rename the seller', why: 'People say store.', by: 'Codex', chats: ['chat-1', 'chat-2'], createdAt: 1, updatedAt: 3,
    repositories: [{ name: 'api', branch: 'rename', what: 'Renames the endpoints', after: [] }, { name: 'web', branch: 'rename', what: 'Uses the new endpoints', after: ['api'] }], without: []
  })
  assert.deepEqual(descriptionsFor(newFolder()), [])
})

test('in a task folder there is one description, whatever the branches are called', async () => {
  const folder = newFolder()
  const inTask = (task) => context(folder, { task, checkouts: new Map([['api', on('one')], ['web', on('two')], ['docs', on('main', { isLoose: true })]]) })
  await describe({ title: 'First', repositories: [{ name: 'api' }] }, inTask('task:1'))
  await describe({ repositories: [{ name: 'web' }, { name: 'docs' }] }, inTask('task:1'))
  await describe({ title: 'Second', repositories: [{ name: 'api' }] }, inTask('task:2'))
  assert.deepEqual(descriptionsFor(folder).map(({ task, title, repositories }) => [task, title, repositories.length]).sort(), [['task:1', 'First', 3], ['task:2', 'Second', 1]])
})

test('an agent can take a repository out again', async () => {
  const folder = newFolder()
  const at = (more) => context(folder, more)
  await describe({ title: 'Rename the seller', repositories: [{ name: 'api', what: 'x' }, { name: 'web', what: 'x', after: ['api'] }] }, at())
  // By now it's back on main there.
  const checkouts = new Map([['api', on('rename')], ['web', on('main')]])
  await describe({ repositories: [{ name: 'web', what: '' }] }, at({ checkouts }))
  const namesNow = () => descriptionsFor(folder).map(({ repositories, without }) => [repositories.map(({ name }) => name), without])
  // A review can have been about it, so this isn't the same as never naming it.
  assert.deepEqual(namesNow(), [[['api'], ['web']]])
  await assert.rejects(describe({ repositories: [{ name: 'api', what: '' }] }, at({ checkouts })), /A change needs at least one repository/)
  // Somebody else still waits for it.
  await describe({ repositories: [{ name: 'api' }, { name: 'web', what: 'x', after: ['api'] }] }, at())
  assert.deepEqual(namesNow(), [[['api', 'web'], []]])
  await assert.rejects(describe({ repositories: [{ name: 'api', what: '' }] }, at()), /web waits for "api", which isn't part of this change/)
  // The repository itself is gone.
  checkouts.delete('web')
  await assert.rejects(describe({ repositories: [{ name: 'app', what: '' }] }, at({ checkouts })), /no repository "app" here/)
  await describe({ repositories: [{ name: 'web', what: '' }] }, at({ checkouts }))
  assert.deepEqual(descriptionsFor(folder).map(({ repositories }) => repositories.map(({ name }) => name)), [['api']])
})

test('reads an order where everything waits for everything before it as fast as any other', async () => {
  const names = Array.from({ length: 60 }, (_, index) => `repo-${index}`)
  const repositories = names.map((name, index) => ({ name, what: 'x', after: names.slice(0, index) }))
  const folder = newFolder()
  // One path after the other, this would take longer than anybody lives.
  await describe({ title: 'Everything', repositories }, context(folder, { checkouts: new Map(names.map((name) => [name, on('all')])) }))
  assert.equal(descriptionsFor(folder)[0].repositories.at(-1).after.length, 59)
})

test('says what is wrong, and what to do about it', async () => {
  await refuses({ repositories: [{ name: 'api' }] }, {}, /Give the change a title/)
  await refuses({ title: 'x' }, {}, /Name the repositories/)
  await refuses({ title: 'x', repositories: [{ name: 'app' }] }, {}, /no repository "app" here\. There are: api, web, docs, shared/)
  await refuses({ title: 'x', repositories: [{ name: '../api' }] }, {}, /no repository "\.\.\/api"/)
  await refuses({ title: 'x', repositories: [{ name: 'docs' }] }, {}, /docs is on main.*Create a branch there first.*If the person wants the work to stay where it is, go on without a description/)
  await refuses({ title: 'x', repositories: [{ name: 'shared' }] }, {}, /shared isn't on a branch/)
  await refuses({ title: 'x', repositories: [{ name: 'api', after: ['web'] }] }, {}, /api waits for "web", which isn't part of this change/)
  await refuses({ title: 'x', repositories: [{ name: 'api', after: ['web'] }, { name: 'web', after: ['api'] }] }, {}, /wait for each other.*api → web → api/)
  await refuses({ title: 'x', repositories: [{ name: 'api', after: ['api'] }] }, {}, /wait for each other/)
  await refuses({ title: 'x', repositories: [{ name: 'api', after: 'web' }] }, {}, /list of repository names/)
  await refuses({ title: 'x'.repeat(121), repositories: [{ name: 'api' }] }, {}, /"title" is too long: 121 characters, and 120 fit/)
  await refuses({ title: 7, repositories: [{ name: 'api' }] }, {}, /"title" has to be text/)
})

test('a file that nobody can read is as good as none', () => {
  const folder = newFolder()
  write(process.env.HOME, '.monorepofy/changes/broken.json', '{')
  write(process.env.HOME, '.monorepofy/changes/strange.json', JSON.stringify({ id: 1, project: folder }))
  write(process.env.HOME, '.monorepofy/changes/old.json', JSON.stringify({ id: 'old', project: folder, title: 'Old', repositories: [{ name: 'api', branch: 'x' }, { name: 8 }] }))
  assert.deepEqual(descriptionsFor(folder), [{ id: 'old', project: folder, projectId: null, task: null, title: 'Old', why: '', by: null, chats: [], createdAt: 0, updatedAt: 0, repositories: [{ name: 'api', branch: 'x', what: '', after: [] }], without: [] }])
})

test("a description from a task folder is found by the project's ID, also when Orca doesn't say where that is", async () => {
  const [folder, task] = [newFolder(), newFolder()]
  await describe({ title: 'Rename the seller', repositories: [{ name: 'api' }] }, context(task, { task: 'task:1', projectId: 'shop' }))
  await describe({ repositories: [{ name: 'web' }] }, context(folder, { task: 'task:1', projectId: 'shop' }))
  assert.deepEqual(descriptionsFor(folder, 'shop').map(({ repositories }) => repositories.map(({ name }) => name)), [['api', 'web']])
  assert.deepEqual([descriptionsFor(newFolder(), 'other'), descriptionsFor(newFolder())], [[], []])
})

test('an order that somebody wrote by hand only counts when it is one', () => {
  const orderIn = (after) => {
    const folder = newFolder()
    write(process.env.HOME, '.monorepofy/changes/by-hand.json', JSON.stringify({ id: 'by-hand', project: folder, title: 'By hand', repositories: ['api', 'web'].map((name) => ({ name, branch: 'x', after: after[name] })) }))
    return descriptionsFor(folder)[0].repositories.map((part) => part.after)
  }
  assert.deepEqual(orderIn({ web: ['api'] }), [[], ['api']])
  for (const after of [{ api: ['web'], web: ['api'] }, { api: ['api'] }, { api: [7] }, { api: ['app'], web: ['api'] }]) assert.deepEqual(orderIn(after), [[], []])
})

test('what nobody touched for half a year goes when somebody writes something new', async () => {
  const folder = newFolder()
  const DAY_MS = 24 * 60 * 60_000
  const now = Date.now()
  for (const days of [181, 179, 0]) await describe({ title: `${days} days ago`, repositories: [{ name: 'api' }] }, context(folder, { task: `task:${days}`, now: now - days * DAY_MS }))
  assert.deepEqual(descriptionsFor(folder).map(({ title }) => title).sort(), ['0 days ago', '179 days ago'])
})

test('nothing gets lost when several agents write at the same time', async () => {
  const folder = newFolder()
  const names = ['a', 'b', 'c', 'd', 'e', 'f']
  const script = write(newFolder(), 'describe.mjs', `
import { describe } from ${JSON.stringify(pathToFileURL(join(import.meta.dirname, '../src/descriptions.mjs')).href)}
const [folder, name] = process.argv.slice(2)
const checkouts = new Map([[name, { branch: 'rename', isLoose: false }]])
await describe({ title: 'Together', repositories: [{ name, what: 'Part ' + name }] }, { folder, task: 'task:1', by: name, checkouts })`)
  await Promise.all(names.map((name) => promisify(execFile)(process.execPath, [script, folder, name])))
  const found = descriptionsFor(folder)
  assert.equal(found.length, 1)
  assert.deepEqual(found[0].repositories.map(({ name }) => name).sort(), names)
})
