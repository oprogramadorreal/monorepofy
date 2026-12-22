import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { installServer } from '../src/home.mjs'
import { startAgent } from '../demo/agent.mjs'
import { startServer } from './agents.mjs'
import { git, manyRepos, newFolder, write } from './helpers.mjs'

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
  const { send } = startServer(join(manyRepos('api', 'web'), 'api'))
  assert.equal('instructions' in (await send('initialize', { protocolVersion: '2025-11-25' })).result, false)
  assert.deepEqual((await send('tools/list')).result.tools, [])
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
  assert.match(await call('changes'), /## Not on a branch yet\n- web: 1 file on main: loose\.js/)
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
