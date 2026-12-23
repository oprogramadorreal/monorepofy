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
    id: first.id, project: folder, projectId: null, task: null, place: null, title: 'Rename the seller', why: 'People say store.', by: 'Codex', chats: [{ id: 'chat-1', at: 1 }, { id: 'chat-2', at: 2 }], createdAt: 1, updatedAt: 3,
    repositories: [{ name: 'api', branch: 'rename', goesTo: null, what: 'Renames the endpoints', after: [], at: 3, orderAt: 1 }, { name: 'web', branch: 'rename', goesTo: null, what: 'Uses the new endpoints', after: ['api'], at: 2, orderAt: 2 }], without: [], earlier: []
  })
  assert.deepEqual(descriptionsFor(newFolder()), [])
})

test('what somebody said about one repository does not get newer because of another one', async () => {
  const folder = newFolder()
  const say = (now, repositories, branches = {}, more = {}) => describe({ ...(now === 1 && { title: 'Rename the seller' }), repositories }, context(folder, { now, checkouts: new Map(['api', 'docs', 'web'].map((name) => [name, on('rename', branches[name])])), ...more }))
  await say(1, ['api', 'docs', 'web'].map((name) => ({ name, what: 'x' })), { docs: { goesTo: 'their-name' } })
  await say(2, [{ name: 'api', what: 'More', after: [] }])
  await say(3, [{ name: 'api', what: 'Even more' }, { name: 'web', what: '' }])
  // Where a branch goes can be unknown the next time.
  await say(4, [{ name: 'docs', what: 'x' }], {}, { task: null, place: '/tasks/rename' })
  const [{ repositories, without, updatedAt, place }] = descriptionsFor(folder)
  assert.deepEqual([repositories.map(({ name, goesTo, at, orderAt }) => [name, goesTo, at, orderAt]), without, updatedAt, place], [[['api', null, 3, 2], ['docs', 'their-name', 4, 1]], [{ name: 'web', at: 3 }], 4, '/tasks/rename'])
  // On another branch, it goes somewhere else, and what was said before keeps its time.
  await say(5, [{ name: 'api' }, { name: 'docs', what: 'x' }], { docs: { branch: 'next' } })
  const [next] = descriptionsFor(folder)
  assert.deepEqual([next.repositories, ...next.earlier.map((item) => item.repositories)].map((parts) => parts.map(({ name, branch, goesTo, at }) => [name, branch, goesTo, at].join(' '))), [['api rename  5', 'docs next  5'], ['api rename  3', 'docs rename their-name 4']])
})

test('in a task folder there is one description, whatever the branches are called', async () => {
  const folder = newFolder()
  const inTask = (task) => context(folder, { task, checkouts: new Map([['api', on('one')], ['web', on('two')], ['docs', on('main', { isLoose: true })]]) })
  await describe({ title: 'First', repositories: [{ name: 'api' }] }, inTask('task:1'))
  await describe({ repositories: [{ name: 'web' }, { name: 'docs' }] }, inTask('task:1'))
  await describe({ title: 'Second', repositories: [{ name: 'api' }] }, inTask('task:2'))
  assert.deepEqual(descriptionsFor(folder).map(({ task, title, repositories }) => [task, title, repositories.length]).sort(), [['task:1', 'First', 3], ['task:2', 'Second', 1]])
})

test('in a task folder, other branches with another title are the next change', async () => {
  const folder = newFolder()
  let now = 0
  const say = (title, branches) => describe({ ...(title && { title }), repositories: Object.keys(branches).map((name) => ({ name, what: 'x' })) }, context(folder, { task: 'task:1', now: ++now, checkouts: new Map(Object.entries(branches).map(([name, branch]) => [name, on(branch)])) }))
  const all = () => Object.fromEntries(descriptionsFor(folder).map(({ title, repositories }) => [title, repositories.map(({ name, branch }) => `${name} ${branch}`).join(', ')]))
  await say('Add a login', { api: 'login', web: 'login' })
  // For the same branches, or for a repository that wasn't there yet, it's only a better title.
  await say('Let people log in', { api: 'login' })
  await say('Let customers log in', { docs: 'typo' })
  assert.deepEqual(all(), { 'Let customers log in': 'api login, web login, docs typo' })
  await say('Reset a password', { api: 'reset' })
  assert.deepEqual(all(), { 'Let customers log in': 'api login, web login, docs typo', 'Reset a password': 'api reset' })
  // From here on, the title says which one it is, or else the branch.
  await say(null, { web: 'login' })
  await say('Reset a password', { web: 'login' })
  await say('Send a new password', { shared: 'reset' })
  assert.deepEqual(all(), { 'Let customers log in': 'api login, web login, docs typo', 'Send a new password': 'api reset, web login, shared reset' })
  // Without a title, it goes on with the newest one.
  await say(null, { api: 'again' })
  assert.deepEqual(all(), { 'Let customers log in': 'api login, web login, docs typo', 'Send a new password': 'api again, web login, shared reset' })
  await say('Remember people', { docs: 'cookies' })
  assert.deepEqual(Object.keys(all()).sort(), ['Let customers log in', 'Remember people', 'Send a new password'])
})

test('remembers what it said about the branches from before, until it says something newer', async () => {
  const folder = newFolder()
  let now = 0
  const say = (branches, more = {}) => describe({ title: 'Add a login', repositories: Object.keys(branches).map((name) => ({ name, what: 'x', ...more[name] })) }, context(folder, { task: 'task:1', now: ++now, checkouts: new Map(Object.entries(branches).map(([name, branch]) => [name, on(branch)])) }))
  const earlier = () => descriptionsFor(folder)[0].earlier.map(({ updatedAt, repositories }) => [updatedAt, ...repositories.map(({ name, branch, after }) => `${[name, branch, ...after].join(' ')}`)])
  await say({ api: 'login', web: 'login' }, { web: { after: ['api'] } })
  await say({ api: 'login' })
  assert.deepEqual(earlier(), [])
  await say({ api: 'more' })
  assert.deepEqual(earlier(), [[2, 'api login', 'web login api']])
  await say({ web: 'more' })
  assert.deepEqual(earlier(), [[3, 'api more', 'web login api'], [2, 'api login', 'web login api']])
  // Back on the first one, and this time without an order.
  await say({ api: 'login', web: 'login' }, { web: { after: [] } })
  assert.deepEqual(earlier(), [[4, 'api more', 'web more api'], [3, 'api more', 'web login api']])
  // What somebody takes out was never a part of it, also when something else from there is one later.
  await say({ api: '', web: 'login' }, { api: { what: '' }, web: { after: [] } })
  assert.deepEqual(earlier(), [[4, 'web more']])
  await say({ api: 'other' })
  assert.deepEqual(earlier(), [[4, 'web more']])
  // Nobody goes on with that many while the first ones are still open.
  for (let i = 0; i < 20; i++) await say({ api: `try-${i}` })
  assert.deepEqual([earlier().length, earlier()[0].at(-1)], [10, 'api try-18'])
})

test('an agent can take a repository out again', async () => {
  const folder = newFolder()
  const at = (more) => context(folder, more)
  await describe({ title: 'Rename the seller', repositories: [{ name: 'api', what: 'x' }, { name: 'web', what: 'x', after: ['api'] }] }, at())
  // By now it's back on main there.
  const checkouts = new Map([['api', on('rename')], ['web', on('main')]])
  await describe({ repositories: [{ name: 'web', what: '' }] }, at({ checkouts }))
  const namesNow = () => descriptionsFor(folder).map(({ repositories, without }) => [repositories, without].map((some) => some.map(({ name }) => name)))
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

test("an agent takes a repository out of its own change, and not out of somebody else's", async () => {
  const folder = newFolder()
  const says = (chat, branch, said, now) => describe(said, context(folder, { chat, now, checkouts: new Map(['api', 'docs', 'web'].map((name) => [name, on(branch)])) }))
  await says('one', 'sign-in', { title: 'Sign in', repositories: [{ name: 'api', what: 'x' }, { name: 'web', what: 'x' }] }, 1)
  await says('two', 'export', { title: 'Export', repositories: [{ name: 'api', what: 'x' }, { name: 'web', what: 'x' }] }, 2)
  const namesNow = () => Object.fromEntries(descriptionsFor(folder).map(({ title, repositories }) => [title, repositories.map(({ name }) => name)]))
  // By now, web is on a branch that nobody described.
  await says('one', 'main', { repositories: [{ name: 'web', what: '' }] }, 3)
  assert.deepEqual(namesNow(), { 'Sign in': ['api'], Export: ['api', 'web'] })
  // Something else can say that this change needs it, so it can also be out without ever being in.
  await says('one', 'main', { repositories: [{ name: 'docs', what: '' }] }, 4)
  assert.deepEqual(descriptionsFor(folder).find(({ title }) => title === 'Sign in').without, [{ name: 'web', at: 3 }, { name: 'docs', at: 4 }])
  // Not every agent knows its own chat. Then it's the newest one.
  await says(null, 'main', { repositories: [{ name: 'web', what: '' }] }, 5)
  assert.deepEqual(namesNow(), { 'Sign in': ['api'], Export: ['api'] })
})

test('taking a repository out is about the own change, whatever is checked out there by now', async () => {
  const folder = newFolder()
  const says = (chat, branches, said, now) => describe(said, context(folder, { chat, now, checkouts: new Map(['api', 'docs', 'web'].map((name) => [name, on(branches[name] ?? 'main')])) }))
  const both = [{ name: 'api', what: 'x' }, { name: 'web', what: 'x' }]
  const namesNow = () => Object.fromEntries(descriptionsFor(folder).map(({ title, repositories }) => [title, repositories.map(({ name }) => name)]))
  const [signIn, exporting] = [{ api: 'sign-in', web: 'sign-in' }, { api: 'export', web: 'export' }]
  await says('one', signIn, { title: 'Sign in', repositories: both }, 1)
  await says('two', exporting, { title: 'Export', repositories: both }, 2)
  // The other agent has its own branches checked out meanwhile.
  await says('one', exporting, { repositories: [{ name: 'web', what: '' }] }, 3)
  assert.deepEqual(namesNow(), { 'Sign in': ['api'], Export: ['api', 'web'] })
  // With something that stays, the branch of that one says which change it is.
  await says('two', signIn, { title: 'Sign in again', repositories: [{ name: 'api', what: 'x' }, { name: 'web', what: '' }] }, 4)
  assert.deepEqual(namesNow(), { 'Sign in again': ['api'], Export: ['api', 'web'] })
  await says(null, { api: 'export', web: 'sign-in' }, { repositories: [{ name: 'web', what: '' }, { name: 'api', what: 'More' }] }, 5)
  assert.deepEqual(namesNow(), { 'Sign in again': ['api'], Export: ['api'] })
  // An agent with two changes that both have it means the one on the branch, and otherwise what it said last.
  const last = (chat, web, now) => says(chat, { web }, { repositories: [{ name: 'web', what: '' }] }, now)
  await says('three', { api: 'a', web: 'a' }, { title: 'A', repositories: both }, 6)
  await says('three', { api: 'b', web: 'b' }, { title: 'B', repositories: both }, 7)
  await last('three', 'a', 8)
  assert.deepEqual([namesNow().A, namesNow().B], [['api'], ['api', 'web']])
  // Somebody else can go on with what a first agent described, and take something out of it.
  await last('four', 'b', 9)
  assert.deepEqual(namesNow().B, ['api'])
})

test('an agent goes on with its own change, whoever described another one since then', async () => {
  for (const task of ['task:1', null]) {
    const folder = newFolder()
    let now = 0
    const say = (chat, title, branches) => describe({ ...(title && { title }), repositories: Object.keys(branches).map((name) => ({ name, what: 'x' })) }, context(folder, { task, chat, now: ++now, checkouts: new Map(Object.entries(branches).map(([name, branch]) => [name, on(branch)])) }))
    const all = () => Object.fromEntries(descriptionsFor(folder).map(({ title, repositories }) => [title, repositories.map(({ name, branch }) => `${name} ${branch}`).join(', ')]))
    await say('one', 'Add a login', { api: 'login' })
    await say('two', 'Reset a password', { api: 'reset' })
    await say('one', 'Add a login', { api: 'login', web: 'both' })
    // Both need the same branch of web.
    await say('two', 'Reset a password', { api: 'reset', web: 'both' })
    await say('one', 'Let people log in', { web: 'both' })
    await say('two', null, { web: 'both' })
    await say('one', 'Add a login', { web: 'both' })
    assert.deepEqual(all(), { 'Add a login': 'api login, web both', 'Reset a password': 'api reset, web both' }, task)
    if (!task) continue
    await say('two', 'Reset a password', { api: 'reset' })
    await say('one', null, { docs: 'more' })
    assert.deepEqual(all(), { 'Add a login': 'api login, web both, docs more', 'Reset a password': 'api reset, web both' })
  }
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
  // The first version didn't write down when each chat said something, so nobody knows which change is whose.
  write(process.env.HOME, '.monorepofy/changes/old.json', JSON.stringify({ id: 'old', project: folder, title: 'Old', chats: ['chat-1', null], repositories: [{ name: 'api', branch: 'x' }, { name: 8 }] }))
  assert.deepEqual(descriptionsFor(folder), [{ id: 'old', project: folder, projectId: null, task: null, place: null, title: 'Old', why: '', by: null, chats: [], createdAt: 0, updatedAt: 0, repositories: [{ name: 'api', branch: 'x', goesTo: null, what: '', after: [], at: 0, orderAt: 0 }], without: [], earlier: [] }])
  // Later ones did, but only once for all of its repositories.
  const parts = [{ name: 'api', branch: 'x' }]
  write(process.env.HOME, '.monorepofy/changes/old.json', JSON.stringify({ id: 'old', project: folder, title: 'Old', updatedAt: 7, repositories: parts, without: ['web', 8], earlier: [{ updatedAt: 5, repositories: parts }] }))
  const [{ repositories, without, earlier }] = descriptionsFor(folder)
  assert.deepEqual([repositories[0].at, without, earlier[0].repositories[0].at], [7, [{ name: 'web', at: 7 }], 5])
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
