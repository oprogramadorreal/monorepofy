import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import test from 'node:test'
import { approvalOf, nextOf } from '../src/view.mjs'
import { commit, git, linesOf, manyRepos, newFolder, newRepo, openSession, push, saveRun, write } from './helpers.mjs'

const headOf = (repo) => git(repo, 'rev-parse', 'HEAD')
const mark = (text) => `? ${createHash('sha1').update(text).digest('hex')}`

/** A task of Adversarial Collab that stays on the branch that's there. What it was like at the start is what's there now. */
function newTaskIn(folder, names, { changes = {}, ...more } = {}) {
  const repos = Object.fromEntries(names.map((name) => [name, { head: headOf(join(folder, name)), branch: 'main', changes: changes[name] ?? {} }]))
  const run = saveRun({ workspace: folder, goal: 'current-branch', start: { repos }, ...more })
  const commits = (...of) => of.map((repo) => ({ repo, branch: 'main', base: repos[repo].head, id: headOf(join(folder, repo)) }))
  return {
    /** Everything it did so far is approved. */
    approve: (...of) => saveRun({ ...run, status: 'approved', rounds: [{ number: 1, result: 'approved', commits: commits(...of) }] })
  }
}
const looseIn = ({ notOnABranch }) => notOnABranch.map(({ repo, files }) => `${repo} ${files.map(({ path }) => path)}`)
const nextIn = ({ changes: [change] }) => {
  const { title, text } = nextOf(change)
  return [title, text]
}

test('what a task does on main is one change, and it is over when all of it is pushed', async () => {
  const folder = manyRepos('api', 'docs', 'web')
  const [api, web] = ['api', 'web'].map((name) => join(folder, name))
  // Somebody's own work, from before.
  commit(api, { 'mine.js': 'x\n' })
  write(web, 'notes.txt', 'x\n')
  const { approve } = newTaskIn(folder, ['api', 'docs', 'web'], { changes: { web: { 'notes.txt': mark('x\n') } } })
  const session = openSession(folder, { 'example/api': [], 'example/docs': [], 'example/web': [] })
  const started = await session.look()
  assert.deepEqual([linesOf(started), looseIn(started), started.looseRuns.length], [[], ['api mine.js', 'web notes.txt'], 1])

  commit(api, { 'login.js': 'x\n' })
  write(web, 'form.js', 'x\n')
  const running = await session.look()
  assert.deepEqual([linesOf(running), looseIn(running), running.looseRuns.length], [[['api main run login.js in original', 'web main run form.js,notes.txt in original']], ['api mine.js'], 0])
  assert.deepEqual([running.changes[0].isGuess, running.changes[0].untouched, running.changes[0].parts[1].fromBefore], [false, ['docs'], ['notes.txt']])
  // It can push whenever it wants. That doesn't mean that it's done.
  push(api, 'main')
  assert.equal((await session.look()).changes[0].isFinished, false)

  git(web, 'add', 'form.js')
  git(web, 'commit', '-qm', 'Show a form')
  approve('api', 'web')
  await session.askGitHub()
  const approved = await session.look()
  assert.deepEqual(nextIn(approved), ['Push web', '1 commit is only on this computer. For a pull request, move it to a branch first.'])
  assert.equal(approvalOf(approved.changes[0]).text, 'Exactly as it is now.')
  push(web, 'main')
  const pushed = await session.look()
  assert.deepEqual([pushed.changes[0].isFinished, ...nextIn(pushed), looseIn(pushed)], [true, 'On main', 'In every repository.', ['web notes.txt']])

  // What comes later isn't part of it, whatever is checked out.
  commit(api, { 'later.js': 'x\n' })
  git(web, 'switch', '-qc', 'other')
  const later = await session.look()
  assert.deepEqual([linesOf(later)[0], looseIn(later)], [['api main run login.js in original', 'web main run form.js in original'], ['api later.js']])
  // Once somebody writes the branch again, nobody can tell anymore.
  git(api, 'reset', '-q', '--hard', 'HEAD~2')
  commit(api, { 'login.js': 'y\n' })
  assert.deepEqual(linesOf(await session.look())[0], ['web main run form.js in original'])
})

test('a task ends where the next one starts in the same place', async () => {
  const folder = manyRepos('api', 'web')
  const api = join(folder, 'api')
  // Somebody closed its chats, but its file still says that it runs.
  newTaskIn(folder, ['api', 'web'], { id: 'first', createdAt: Date.now() - 2000 })
  commit(api, { 'one.js': 'x\n' })
  newTaskIn(folder, ['api', 'web'], { id: 'second', createdAt: Date.now() - 1000 })
  commit(api, { 'two.js': 'x\n' })
  write(join(folder, 'web'), 'two.js', 'x\n')
  const found = await openSession(folder).look()
  assert.deepEqual(found.changes.map(({ run }) => run.id), ['second', 'first'])
  assert.deepEqual([linesOf(found), looseIn(found)], [[['api main run two.js in original', 'web main run two.js in original'], ['api main run one.js in original']], []])
})

test('without a remote, a task is done when it is over', async () => {
  const folder = newFolder('shop')
  for (const name of ['api', 'web']) newRepo(join(folder, name), { url: null })
  const { approve } = newTaskIn(folder, ['api', 'web'])
  write(join(folder, 'api'), 'login.js', 'x\n')
  const session = openSession(folder)
  const running = await session.look()
  assert.deepEqual([linesOf(running), looseIn(running)], [[['api main run login.js in original']], []])
  commit(join(folder, 'api'))
  approve('api')
  const over = await session.look()
  assert.deepEqual([linesOf(over), ...nextIn(over)], [[['api main run login.js in original']], 'On main', ''])
})

test('on a branch with earlier work, an approval is only for what came since the task started', async () => {
  const folder = manyRepos('api', 'web')
  const api = join(folder, 'api')
  git(api, 'switch', '-qc', 'login')
  commit(api, { 'before.js': 'x\n' })
  const head = headOf(api)
  const id = commit(api, { 'after.js': 'x\n' })
  saveRun({ workspace: folder, goal: 'current-branch', status: 'approved', start: { repos: { api: { head, branch: 'login', changes: {} } } }, rounds: [{ number: 1, result: 'approved', commits: [{ repo: 'api', id, branch: 'login', base: head }] }] })
  const { changes: [change] } = await openSession(folder).look()
  assert.deepEqual(change.parts.map(({ files }) => files.map(({ path }) => path)), [['after.js', 'before.js']])
  assert.deepEqual([approvalOf(change).tone, approvalOf(change).text], ['neutral', "What was on the branch before the task isn't part of it, in api."])
})
