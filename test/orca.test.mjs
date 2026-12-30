import assert from 'node:assert/strict'
import { symlinkSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { agentsInOrca, effortsOf, openAgent, projectsInOrca } from '../src/orca.mjs'
import { newFolder, read, write } from './helpers.mjs'

/**
 * From now on, Node stands in for Orca's command line. It answers `orca project list` with `says.project`, and
 * `orca agent launch` with the next one of `says.launch`, as it is. What comes back tells what somebody asked for.
 */
function fakeOrca(says) {
  const folder = newFolder('orca')
  write(folder, 'asked', '')
  const script = write(folder, 'orca.cjs', `const { argv, exit } = process
const { appendFileSync, readFileSync, writeSync } = require('fs')
const says = ${JSON.stringify(says)}
const asked = require('path').join(__dirname, 'asked')
if (argv.includes('--json')) {
  const [group, name, ...more] = [require('path').basename(argv[1]), ...argv.slice(2)]
  const launches = readFileSync(asked, 'utf8').split('["launch"').length - 1
  appendFileSync(asked, JSON.stringify([name, ...more]) + '\\n')
  const result = says[group === 'agent' ? name : group]
  writeSync(1, JSON.stringify(name === 'launch' ? (result[launches] ?? null) : result ? { ok: true, result } : { ok: false }))
  exit(0)
}`)
  Object.assign(process.env, { ORCA_CLI_COMMAND: process.execPath, NODE_OPTIONS: `--require=${JSON.stringify(script.replaceAll('\\', '/'))}` })
  return (name) => read(folder, 'asked').split('\n').filter(Boolean).map((line) => JSON.parse(line)).filter(([first]) => first === name).map(([, ...args]) => args)
}

const shop = newFolder('shop')
/** The same folder as Git or a person could write it. */
const loosely = (...names) => [shop, '.', ...names].join('/')
const repo = (id, path, more = {}) => ({ id, path, ...more })
const member = (name, more = {}) => ({ kind: 'git', repoId: name, displayName: name, ...more })

test("knows Orca's projects on this computer, and which repositories somebody chose", async () => {
  fakeOrca({
    repo: { repos: [repo('shop', loosely()), repo('api', loosely('api')), repo('far', '/srv/far', { connectionId: 'server' })] },
    project: {
      projects: [
        { id: 'one', displayName: 'Shop', kind: 'folder', sourceRepoIds: ['shop'], members: [member('api', { defaultBaseBranch: 'develop', description: 'The server' }), member('web', { sourcePath: loosely('web') }), member('gone'), member('far', { sourceHostId: 'server', sourcePath: '/srv/far' }), { kind: 'folder', displayName: 'notes', sourcePath: loosely('notes') }] },
        { id: 'two', displayName: 'Plain', kind: 'folder', sourceRepoIds: ['shop'] },
        { id: 'three', displayName: 'One repository', kind: 'git', sourceRepoIds: ['api'] },
        { id: 'four', displayName: 'Far away', kind: 'folder', sourceRepoIds: ['far'] }
      ]
    }
  })
  assert.deepEqual(await projectsInOrca(), [
    { id: 'one', name: 'Shop', folder: shop, members: [
      { name: 'api', folder: join(shop, 'api'), remote: null, base: 'develop', about: 'The server' },
      { name: 'web', folder: join(shop, 'web'), remote: null, base: null, about: null }
    ] },
    { id: 'two', name: 'Plain', folder: shop, members: null }
  ])
})

test('knows where a project really is when it is behind a link', async () => {
  const link = join(newFolder(), 'shop')
  write(shop, 'api/app.js', 'x\n')
  symlinkSync(shop, link, 'junction')
  fakeOrca({ repo: { repos: [repo('shop', link)] }, project: { projects: [{ id: 'one', displayName: 'Shop', kind: 'folder', sourceRepoIds: ['shop'], members: [member('api', { sourcePath: join(link, 'api') })] }] } })
  const [{ folder, members }] = await projectsInOrca()
  assert.deepEqual([folder, members.map((item) => item.folder)], [shop, [join(shop, 'api')]])
})

test('knows which repositories are in one group of the sidebar, and leaves out what somebody hid or has elsewhere', async () => {
  const inGroup = (id, more = {}) => repo(id, loosely(id), { displayName: id, kind: 'git', projectGroupId: 'g', ...more })
  const known = async (...others) => {
    fakeOrca({ repo: { repos: [inGroup('web'), inGroup('api'), inGroup('far', { connectionId: 'server' }), inGroup('old', { hiddenAt: 1 }), ...others] }, project: { projects: [{ id: 'one', displayName: 'api', kind: 'git', sourceRepoIds: ['api'] }] } })
    return (await projectsInOrca()).map(({ id, isGroup, name, folder, strangers, members }) => [id, isGroup, name, folder, strangers, members.map((item) => item.folder)])
  }
  const folders = [join(shop, 'api'), join(shop, 'web')]
  assert.deepEqual(await known(inGroup('hidden', { projectGroupId: null, hiddenAt: 1 })), [['group:g', true, 'shop', shop, [], folders]])
  assert.deepEqual(await known(inGroup('clock', { projectGroupId: null })), [['group:g', true, 'api and web', null, ['clock'], folders]])
  assert.deepEqual(await known(inGroup('clock', { projectGroupId: 'other' })), [['group:g', true, 'api and web', null, ['clock'], folders]])
})

test("without an answer from Orca, nobody knows its projects", async () => {
  fakeOrca({ repo: { repos: [] } })
  assert.equal(await projectsInOrca(), null)
})

const agent = (id, more = {}) => ({ id, name: { claude: 'Claude', codex: 'Codex' }[id], default: false, ...more })
const opened = (outcome) => ({ ok: true, result: { outcome: { kind: 'structured', sessionId: 's' }, prompt: { outcome } } })
const refused = (error) => ({ ok: false, error })
const prompt = '--focus "this"\nand $that %PATH%'
const open = () => openAgent({ folder: shop, prompt })

test("opens the person's default agent in the workspace, and shows it", async () => {
  const asked = fakeOrca({ installed: { agents: [agent('claude'), agent('codex', { default: true })] }, launch: [opened('journaled')] })
  assert.deepEqual(await open(), { isAsked: true, name: 'Codex' })
  assert.deepEqual(asked('installed'), [[`--worktree=path:${shop}`, '--json']])
  // It's a chat or a terminal, as the person likes it, so nothing in here says which.
  assert.deepEqual(asked('launch'), [['--agent=codex', `--worktree=path:${shop}`, `--prompt=${prompt}`, '--focus', '--json']])
})

test('chooses no agent for somebody who did not, also when there is only one', async () => {
  for (const agents of [[agent('claude'), agent('codex')], [agent('codex')]]) {
    const asked = fakeOrca({ installed: { agents }, launch: [opened('journaled')] })
    await assert.rejects(open, /^Problem: Choose a default agent in Settings → Agents first/)
    assert.deepEqual(asked('launch'), [])
  }
  fakeOrca({ installed: { agents: [] } })
  await assert.rejects(open, /^Problem: Orca can't find an agent on this computer/)
  fakeOrca({})
  await assert.rejects(open, /^Problem: Orca didn't say which agents it has/)
})

test('never opens a second agent when only the answer about the first one got lost', async () => {
  const installed = { agents: [agent('claude', { default: true })] }
  const lost = refused({ code: 'agent_session_operation_unknown', message: 'Orca could not confirm it.', data: { operationId: 'op-1' } })
  const asked = fakeOrca({ installed, launch: [lost, opened('journaled')] })
  assert.deepEqual(await open(), { isAsked: true, name: 'Claude' })
  assert.deepEqual(asked('launch').map((args) => args.filter((arg) => arg.startsWith('--retry'))), [[], ['--retry-launch=op-1']])
  for (const launch of [[lost, lost], []]) {
    fakeOrca({ installed, launch })
    await assert.rejects(open, /^Problem: Orca didn't say whether it opened Claude\. Look for a new tab before you press again\.$/)
  }
})

test('says when the agent has nothing to do yet, or why there is none', async () => {
  const installed = { agents: [agent('claude', { default: true })] }
  for (const outcome of ['not-delivered', 'unconfirmed']) {
    fakeOrca({ installed, launch: [opened(outcome)] })
    assert.deepEqual(await open(), { isAsked: false, name: 'Claude' })
  }
  fakeOrca({ installed, launch: [refused({ code: 'agent_unconfigured', message: 'Agent claude is not installed on this host.' })] })
  await assert.rejects(open, /^Problem: Orca couldn't open Claude: Agent claude is not installed on this host\.$/)
})

const model = (id, more = {}) => ({ id, label: id.toUpperCase(), isDefault: false, efforts: [{ value: 'low', label: 'Low' }, { value: 'high', label: 'High' }], ...more })
const models = (...all) => [{ agent: 'codex', models: all }]

test('opens the agent that somebody chose, with the effort that they chose, on its own model', async () => {
  const says = { installed: { agents: [agent('claude', { default: true }), agent('codex')] }, models: models(model('a'), model('b', { isDefault: true })), launch: [opened('journaled')] }
  const asked = fakeOrca(says)
  assert.deepEqual(await openAgent({ folder: shop, prompt, agent: 'codex', effort: 'high' }), { isAsked: true, name: 'Codex' })
  assert.deepEqual(asked('launch'), [['--agent=codex', `--worktree=path:${shop}`, '--model=b', '--effort=high', `--prompt=${prompt}`, '--focus', '--json']])
  const usual = fakeOrca(says)
  await openAgent({ folder: shop, prompt, agent: 'codex' })
  assert.deepEqual([usual('models'), usual('launch')[0].some((arg) => /model|effort/.test(arg))], [[], false])
})

test('never swaps an agent or an effort for another one', async () => {
  const start = (says, more) => {
    const asked = fakeOrca({ installed: { agents: [agent('claude', { default: true }), agent('codex')] }, launch: [opened('journaled')], ...says })
    return { asked, opening: openAgent({ folder: shop, prompt, agent: 'codex', effort: 'high', ...more }) }
  }
  for (const [says, more, words] of [
    [{}, { agent: 'gemini' }, /can't find the agent that you chose anymore/],
    [{ models: models(model('b', { isDefault: true, efforts: [] })) }, {}, /B doesn't have the effort “high”/],
    [{ models: models(model('a')) }, {}, /doesn't say which model Codex is set to/],
    [{}, {}, /doesn't say which model Codex is set to/]
  ]) {
    const { asked, opening } = start(says, more)
    await assert.rejects(opening, words)
    assert.deepEqual(asked('launch'), [])
  }
})

test('knows the agents here, and how hard each can think', async () => {
  fakeOrca({ installed: { agents: [agent('claude', { default: true }), agent('codex')] }, models: models(model('b', { isDefault: true })) })
  assert.deepEqual(await agentsInOrca(), [{ id: 'claude', name: 'Claude', isDefault: true }, { id: 'codex', name: 'Codex', isDefault: false }])
  assert.deepEqual(await effortsOf('codex'), { model: { id: 'b', name: 'B' }, efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }] })
  assert.deepEqual(await effortsOf('claude'), { model: null, efforts: [] })
})
