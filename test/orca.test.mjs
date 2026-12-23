import assert from 'node:assert/strict'
import { symlinkSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { projectsInOrca } from '../src/orca.mjs'
import { newFolder, write } from './helpers.mjs'

/** From now on, Node stands in for Orca's command line, and answers `orca project list` with `says.project`. */
function fakeOrca(says) {
  const script = write(newFolder('orca'), 'orca.cjs', `const { argv, exit } = process
const says = ${JSON.stringify(says)}
if (argv.includes('--json')) {
  const result = says[require('path').basename(argv[1])]
  require('fs').writeSync(1, JSON.stringify(result ? { ok: true, result } : { ok: false }))
  exit(0)
}`)
  Object.assign(process.env, { ORCA_CLI_COMMAND: process.execPath, NODE_OPTIONS: `--require=${JSON.stringify(script.replaceAll('\\', '/'))}` })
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

test("without an answer from Orca, nobody knows its projects", async () => {
  fakeOrca({ repo: { repos: [] } })
  assert.equal(await projectsInOrca(), null)
})
