import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import test from 'node:test'
import { approvedRound, filesFromBefore, runsIn } from '../src/collab.mjs'
import { newFolder, saveRun, write } from './helpers.mjs'

test('reads the tasks in these folders, the newest first', async () => {
  const [folder, other] = [newFolder('shop'), newFolder('other')]
  saveRun({ id: 'old', workspace: folder, createdAt: 1 })
  saveRun({ id: 'inside', workspace: join(folder, 'api'), createdAt: 2 })
  saveRun({ id: 'elsewhere', workspace: other })
  // A plan changes no files, so there's nothing to see.
  saveRun({ id: 'plan', workspace: folder, goal: 'plan' })
  write(process.env.HOME, '.adversarial-collab/runs/broken/run.json', '{"id": "broken", "workspace":')
  write(process.env.HOME, '.adversarial-collab/runs/strange/run.json', '{"workspace": 7}')
  const runs = await runsIn([folder])
  assert.deepEqual(runs.map(({ id, lead, reviewers }) => [id, lead, reviewers]), [['inside', 'Claude', ['Codex']], ['old', 'Claude', ['Codex']]])
})

test('knows the commits of a round in the old format and in the new one', async () => {
  const folder = newFolder('shop')
  saveRun({ id: 'one', workspace: join(folder, 'api'), createdAt: 2, status: 'approved', rounds: [{ number: 1, result: 'approved', target: 'abc', branch: 'login', base: 'def' }] })
  const commits = [{ repo: 'api', id: 'abc', branch: 'login', base: 'def', isPushed: true }, { repo: 'web', id: 7, branch: 'login' }]
  saveRun({ id: 'many', workspace: folder, createdAt: 1, status: 'running', rounds: [{ number: 1, result: 'blocked', commits }] })
  const [one, many] = await runsIn([folder])
  assert.deepEqual(approvedRound(one).commits, [{ repo: '', id: 'abc', branch: 'login', base: 'def' }])
  assert.deepEqual(many.rounds[0].commits, [{ repo: 'api', id: 'abc', branch: 'login', base: 'def' }])
  assert.equal(approvedRound(many), undefined)
})

test('knows which files were there before the task, as long as nobody touched them', async () => {
  const folder = newFolder('api')
  const sha1 = (text) => createHash('sha1').update(text).digest('hex')
  for (const name of ['same.js', 'edited.js', 'new.js']) write(folder, name, 'now')
  const changes = { 'same.js': `? ${sha1('now')}`, 'edited.js': `? ${sha1('then')}` }
  const files = ['same.js', 'edited.js', 'new.js'].map((path) => ({ path, state: '?' }))
  assert.deepEqual(await filesFromBefore({ start: { repos: { api: { head: 'x', changes } } } }, 'api', folder, files), ['same.js'])
  assert.deepEqual(await filesFromBefore({ start: { head: 'x', changes } }, '', folder, files), ['same.js'])
  assert.deepEqual(await filesFromBefore({ start: { repos: { api: null } } }, 'api', folder, files), [])
  assert.deepEqual(await filesFromBefore({ start: null }, '', folder, files), [])
})
