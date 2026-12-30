import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { installServer } from '../src/home.mjs'
import { startAgent } from '../demo/agent.mjs'
import { startServer } from './agents.mjs'
import { commit, git, manyRepos, newFolder, newRepo, newTask, orcaProject, write } from './helpers.mjs'

const META = 'io.modelcontextprotocol/'

test('speaks with older agents and with newer ones', async () => {
  const { send, input, waiting } = startServer(manyRepos('api', 'web'))
  const { result } = await send('initialize', { protocolVersion: '2025-06-18', clientInfo: { name: 'claude-code' } })
  assert.deepEqual([result.protocolVersion, result.serverInfo.name, 'resultType' in result], ['2025-06-18', 'monorepofy', false])
  assert.match(result.instructions, /2 Git repositories that belong together: api, web/)
  assert.equal((await send('initialize', { protocolVersion: '2099-01-01' })).result.protocolVersion, '2025-11-25')
  assert.deepEqual((await send('ping')).result, {})
  const { result: { tools } } = await send('tools/list')
  assert.deepEqual(tools.map(({ name }) => name), ['changes', 'describe_change', 'related_pull_requests'])

  const _meta = { [`${META}protocolVersion`]: '2026-07-28', [`${META}clientInfo`]: { name: 'codex-mcp-client' }, [`${META}clientCapabilities`]: {} }
  const { result: found } = await send('server/discover', { _meta })
  assert.deepEqual([found.resultType, found.supportedVersions, found._meta[`${META}serverInfo`].name, found.instructions], ['complete', ['2026-07-28'], 'monorepofy', result.instructions])
  assert.deepEqual((({ resultType, cacheScope, tools: all }) => [resultType, cacheScope, all.length])((await send('tools/list', { _meta })).result), ['complete', 'private', 3])
  assert.deepEqual((await send('tools/list', { _meta: { [`${META}protocolVersion`]: '1999-01-01' } })).error, { code: -32022, message: 'Unsupported protocol version', data: { supported: ['2026-07-28'], requested: '1999-01-01' } })

  assert.equal((await send('resources/list')).error.code, -32601)
  assert.equal((await send('toString')).error.code, -32601)
  assert.equal((await send('tools/call', { name: 'delete_everything' })).error.code, -32602)
  const broken = new Promise((resolve) => waiting.set(null, resolve))
  input.write('{"jsonrpc": \n')
  assert.equal((await broken).error.code, -32700)
})

test('stays out of the way where there is only one repository', async () => {
  const { send } = startServer(join(manyRepos('api', 'web'), 'api'), {}, { projects: async () => [] })
  assert.equal('instructions' in (await send('initialize', { protocolVersion: '2025-11-25' })).result, false)
  assert.deepEqual((await send('tools/list')).result.tools, [])
  // That's also so in one repository of a project or a task.
  const folder = manyRepos('api', 'web')
  const shop = orcaProject(folder)
  for (const place of [join(folder, 'api'), join(newTask(folder, 'login', ['api', 'web'], { project: shop.id }), 'api')]) {
    assert.deepEqual((await startServer(place, {}, { projects: async () => [shop] }).send('tools/list')).result.tools, [], place)
  }
})

test('offers what the panel shows, also when a repository of the project is somewhere else', async () => {
  const [folder, elsewhere] = [manyRepos('api'), manyRepos('lib')]
  const lib = join(elsewhere, 'lib')
  const shop = orcaProject(folder, { members: [join(folder, 'api'), lib] })
  let asked = 0
  const { send, call } = startServer(folder, {}, { projects: async () => (asked++, [shop]) })
  const [{ result }, { result: { tools } }] = await Promise.all([send('initialize', {}), send('tools/list')])
  assert.ok(result.instructions.startsWith(`This project holds 2 Git repositories that belong together: api, lib (in ${lib}).`), result.instructions)
  assert.equal(tools.length, 3)
  for (const repo of [join(folder, 'api'), lib]) {
    git(repo, 'switch', '-qc', 'stores')
    commit(repo, { 'stores.js': 'x\n' })
  }
  assert.match(await call('describe_change', { title: 'Call sellers stores', repositories: [{ name: 'api', what: 'x', after: ['lib'] }, { name: 'lib', what: 'y' }] }), /1\. lib, on stores: y\n[^]*2\. api, on stores: x\n/)
  assert.match(await call('changes'), /## Checked out here\n### Call sellers stores/)
  // One answer from Orca is enough for all of this.
  assert.equal(asked, 1)

  // In a task folder, it's only about what is there. The others have their own folder, and somebody else can work in it.
  const task = newTask(elsewhere, 'login', ['lib'], { project: shop.id })
  assert.deepEqual((await startServer(task).send('tools/list')).result.tools, [])
})

test("an agent only hears about its own project, and not about the one around it", async () => {
  const folder = manyRepos('api', 'lib')
  const client = join(folder, 'client')
  newRepo(join(client, 'web'))
  git(join(folder, 'lib'), 'worktree', 'add', '-qb', 'by-hand', join(client, 'lib'))
  write(join(folder, 'api'), 'private-name.js', 'x\n')
  const [outer, inner] = [orcaProject(folder, { members: ['api', 'lib'].map((name) => join(folder, name)) }), orcaProject(client, { members: ['web', 'lib'].map((name) => join(client, name)) })]
  for (const projects of [[outer, inner], [inner, outer]]) {
    const { send, call } = startServer(client, {}, { projects: async () => projects })
    assert.match((await send('initialize', {})).result.instructions, /^This folder holds 2 Git repositories that belong together: lib, web\./)
    const said = await call('changes')
    assert.match(said, /^# client\n2 repositories\. This is the original folder\.\n/)
    assert.doesNotMatch(said, /private-name|api/)
  }
  // And the other way around, a worktree in the folder of the inner one isn't where the outer one's agent works.
  assert.match((await startServer(folder).call('describe_change', { title: 'x', repositories: [{ name: 'lib', what: 'x' }] })).error, /^lib is on main/)
})

test('starts without Orca when that takes too long', async () => {
  // The input of a real server is always open. Here, only Orca's late answer keeps Node running.
  const { send } = startServer(manyRepos('api', 'web'), {}, { projects: () => sleep(3000, []), patienceMs: 50 })
  const started = Date.now()
  assert.match((await send('initialize', {})).result.instructions, /2 Git repositories that belong together: api, web\./)
  assert.ok(Date.now() - started < 3000)
})

test('in the original folder, work has to be on a branch before anybody can describe it', async () => {
  const folder = manyRepos('api', 'web')
  const { send, call } = startServer(folder)
  assert.match((await send('initialize', {})).result.instructions, /create a branch in each repository that you change, with the same name in all of them/)
  assert.match((await call('describe_change', { title: 'x', repositories: [{ name: 'api', what: 'x' }] })).error, /api is on main.*Create a branch there first/)
  git(join(folder, 'api'), 'switch', '-qc', 'stores')
  write(join(folder, 'api'), 'stores.js', 'x\n')
  write(join(folder, 'web'), 'loose.js', 'x\n')
  const answer = await call('describe_change', { title: 'Call sellers stores', repositories: [{ name: 'api', what: 'x' }] })
  assert.match(answer, /There's also work outside of any change, in web \(on main\)/)
  assert.match(await call('changes'), /## Not on a branch yet\n- web: 1 file not committed on main: loose\.js/)
})

test('knows which worktree has the work, when it is next to its repository', async () => {
  const folder = manyRepos('api', 'web')
  git(join(folder, 'api'), 'worktree', 'add', '-qb', 'stores', join(folder, 'api-stores'), 'main')
  write(join(folder, 'api-stores'), 'stores.js', 'x\n')
  assert.match(await startServer(folder).call('describe_change', { title: 'Call sellers stores', repositories: [{ name: 'api', what: 'Has them' }] }), /- api, on stores: Has them\n/)
})

test('starts the way Orca starts it, also before the plugin runs, and after it moved', async (t) => {
  const folder = manyRepos('api', 'web')
  const start = async (plugin) => {
    const { child, send } = startAgent(folder)
    t.after(() => child.kill())
    const [{ result }] = await Promise.all([send('initialize', { protocolVersion: '2025-11-25' }), plugin])
    assert.match(result.instructions, /2 Git repositories/)
    child.stdin.end()
    assert.equal(await new Promise((resolve) => child.on('exit', resolve)), 0)
  }
  const inAMoment = async () => {
    await sleep(700)
    await installServer()
  }
  // A new plugin first runs when the first tab opens, and an agent can be in that one.
  await start(inAMoment())
  await start()
  await installServer(pathToFileURL(join(newFolder(), 'an older version/src/mcp.mjs')))
  await start(inAMoment())
})
