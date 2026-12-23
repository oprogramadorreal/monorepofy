import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { renameSync, statSync, symlinkSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { approvedRound, filesFromBefore, isRunning, runsWhere, spansOf } from '../src/collab.mjs'
import { isInside } from '../src/paths.mjs'
import { asSeen, newFolder, saveRun, write } from './helpers.mjs'

const runsIn = (folder) => runsWhere((run) => isInside(run.folder, folder))

test('reads the tasks that somebody asks for, the newest first', async () => {
  const [folder, other] = [newFolder('shop'), newFolder('other')]
  saveRun({ id: 'old', workspace: folder, createdAt: 1 })
  saveRun({ id: 'inside', workspace: join(folder, 'api'), createdAt: 2 })
  saveRun({ id: 'elsewhere', workspace: other })
  // A plan changes no files, so there's nothing to see.
  saveRun({ id: 'plan', workspace: folder, goal: 'plan' })
  write(process.env.HOME, '.adversarial-collab/runs/broken/run.json', '{"id": "broken", "workspace":')
  write(process.env.HOME, '.adversarial-collab/runs/strange/run.json', '{"workspace": 7}')
  write(process.env.HOME, '.adversarial-collab/runs/nowhere/run.json', '{"workspace": "shop"}')
  const runs = await runsIn(folder)
  assert.deepEqual(runs.map(({ id, lead, reviewers }) => [id, lead, reviewers]), [['inside', 'Claude', ['Codex']], ['old', 'Claude', ['Codex']]])
})

test('knows where a folder was that is gone, also when somebody opened it through a link', async () => {
  const [real, other] = [newFolder('tasks'), newFolder('links')]
  const link = join(other, 'tasks')
  symlinkSync(real, link, 'junction')
  saveRun({ id: 'gone', workspace: join(link, 'login', 'api') })
  assert.deepEqual((await runsIn(join(real, 'login'))).map(({ id, folder }) => [id, folder]), [['gone', join(real, 'login', 'api')]])
})

test('knows the commits of a round in the old format and in the new one', async () => {
  const folder = newFolder('shop')
  saveRun({ id: 'one', workspace: join(folder, 'api'), createdAt: 2, status: 'approved', rounds: [{ number: 1, result: 'approved', target: 'abc', branch: 'login', base: 'def' }] })
  const commits = [{ repo: 'api', id: 'abc', branch: 'login', base: 'def', isPushed: true }, { repo: 'web', id: 7, branch: 'login' }]
  saveRun({ id: 'many', workspace: folder, createdAt: 1, status: 'running', rounds: [{ number: 1, result: 'blocked', commits }] })
  const [one, many] = await runsIn(folder)
  assert.deepEqual(approvedRound(one).commits, [{ repo: '', id: 'abc', branch: 'login', base: 'def' }])
  assert.deepEqual(many.rounds[0].commits, [{ repo: 'api', id: 'abc', branch: 'login', base: 'def' }])
  assert.equal(approvedRound(many), undefined)
})

test('knows what belongs to a task that stays on the branch that is there', async () => {
  const folder = newFolder('shop')
  const start = { repos: { api: { head: 'a1', branch: 'main', changes: {} }, docs: null, shared: { head: 's1', branch: null, changes: {} }, web: { head: 'w1', branch: 'main', changes: {} } } }
  saveRun({ id: 'stays', workspace: folder, goal: 'current-branch', createdAt: 7, start, lead: { agent: 'claude', sessionId: 'chat-1' } })
  const [run] = await runsIn(folder)
  assert.deepEqual([run.staysOnBranch, run.chat], [true, 'chat-1'])
  const span = (repo, base, until) => ({ task: 'stays', at: 7, folder: join(folder, repo), branch: 'main', base, until })
  // While it runs, that's everything since it started.
  assert.deepEqual(spansOf(run), [span('api', 'a1', null), span('web', 'w1', null)])
  const rounds = [{ number: 1, result: 'approved', commits: [{ repo: 'api', id: 'a2', branch: 'main', base: 'a1' }] }]
  assert.deepEqual(spansOf({ ...run, status: 'approved', rounds }), [span('api', 'a1', 'a2')])
  // Nobody is working on it anymore, whatever its file says.
  const tomorrow = Date.now() + 24 * 60 * 60_000
  assert.deepEqual([isRunning(run), isRunning(run, tomorrow), spansOf(run, tomorrow)], [true, false, []])
  assert.deepEqual(spansOf({ ...run, status: 'approved', rounds }, Date.now() + 31 * 24 * 60 * 60_000), [])
  assert.deepEqual(spansOf({ ...run, staysOnBranch: false }), [])
})

test('knows which files were there before the task, as long as nobody touched them', async () => {
  const folder = newFolder('api')
  const sha1 = (text) => createHash('sha1').update(text).digest('hex')
  for (const name of ['same.js', 'edited.js', 'new.js']) write(folder, name, 'now')
  const changes = { 'same.js': `? ${sha1('now')}`, 'edited.js': `? ${sha1('then')}` }
  const files = ['same.js', 'edited.js', 'new.js'].map((path) => ({ path, state: '?' }))
  const parent = dirname(folder)
  const runs = [
    { id: 'many', folder: parent, start: { repos: { api: { head: 'x', changes } } } },
    { id: 'one', folder, start: { head: 'x', changes } },
    { id: 'unread', folder: parent, start: { repos: { api: null } } },
    { id: 'old', folder, start: null },
    { id: 'strange', folder, start: { head: 'x', changes: 'another format' } },
    { id: 'elsewhere', folder: join(parent, 'web'), start: { head: 'x', changes } }
  ]
  const found = Object.entries(await filesFromBefore(runs, { ...asSeen(folder), files })).map(([id, these]) => [id, these.map(({ path }) => path)])
  assert.deepEqual(Object.fromEntries(found), { many: ['same.js'], one: ['same.js'], unread: [], old: [], strange: [] })
})

test('a large file from before the task has another mark, and nobody follows a link out of the folder', async (t) => {
  const [folder, elsewhere] = [newFolder('api'), newFolder()]
  write(folder, 'large.bin', Buffer.alloc(20_000_001))
  write(folder, 'inside/notes.txt', 'mine')
  write(elsewhere, 'notes.txt', 'mine')
  try {
    // This kind works for everybody on Windows, and is a plain link everywhere else.
    symlinkSync(join(folder, 'inside'), join(folder, 'near'), 'junction')
    symlinkSync(elsewhere, join(folder, 'far'), 'junction')
  } catch {
    return t.skip('This computer makes no links.')
  }
  const { size, mtimeMs } = statSync(join(folder, 'large.bin'))
  const mine = `? ${createHash('sha1').update('mine').digest('hex')}`
  const changes = { 'large.bin': `? ${size}-${mtimeMs}`, 'near/notes.txt': mine, 'far/notes.txt': mine }
  const look = { ...asSeen(folder), files: Object.keys(changes).map((path) => ({ path, state: '?' })) }
  const fromBefore = async () => (await filesFromBefore([{ id: 'one', folder, start: { head: 'x', changes } }], look)).one.map(({ path }) => path)
  assert.deepEqual(await fromBefore(), ['large.bin', 'near/notes.txt'])
  // The folder itself can be a link by now.
  const moved = join(newFolder(), 'moved')
  renameSync(folder, moved)
  symlinkSync(moved, folder, 'junction')
  assert.deepEqual(await fromBefore(), [])
})
