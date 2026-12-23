import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'
import { approvalOf, nextOf, notesOf } from '../src/view.mjs'
import { commit, git, linesOf, manyRepos, markOf, newFolder, newRepo, openSession, push, saveRun, write } from './helpers.mjs'

const headOf = (repo) => git(repo, 'rev-parse', 'HEAD')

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
  const { approve } = newTaskIn(folder, ['api', 'docs', 'web'], { changes: { web: { 'notes.txt': markOf('x\n') } } })
  const session = openSession(folder, { 'example/api': [], 'example/docs': [], 'example/web': [] })
  const started = await session.look()
  assert.deepEqual([linesOf(started), looseIn(started), started.looseRuns.length], [[], ['api mine.js', 'web notes.txt'], 1])

  commit(api, { 'login.js': 'x\n' })
  write(web, 'form.js', 'x\n')
  const running = await session.look()
  assert.deepEqual([linesOf(running), looseIn(running), running.looseRuns.length], [[['api main run login.js in original', 'web main run form.js in original']], ['api mine.js', 'web notes.txt'], 0])
  assert.deepEqual([running.changes[0].isGuess, running.changes[0].untouched], [false, ['docs']])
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
  assert.deepEqual([linesOf(later)[0], looseIn(later)], [['api main run login.js in original', 'web main run form.js'], ['api later.js']])
  // It's still on the remote after somebody goes back to where it started.
  git(api, 'reset', '-q', '--hard', 'HEAD~2')
  commit(api, { 'login.js': 'y\n' })
  const again = await session.look()
  assert.deepEqual([linesOf(again)[0], looseIn(again), again.changes[0].isFinished], [['api main run login.js in original', 'web main run form.js'], ['api login.js'], true])
  // Until somebody writes the branch again there too.
  push(api, 'main')
  const gone = await session.look()
  assert.deepEqual([linesOf(gone)[0], gone.changes[0].isFinished], [['api main run ', 'web main run form.js'], false])
})

test('an approval knows every repository that it was for, also after somebody wrote the work again', async () => {
  const folder = manyRepos('api', 'web')
  const [api, web] = ['api', 'web'].map((name) => join(folder, name))
  const { approve } = newTaskIn(folder, ['api', 'web'])
  commit(api, { 'login.js': 'x\n' })
  commit(web, { 'form.js': 'x\n' })
  approve('api', 'web')
  push(api, 'main')
  const session = openSession(folder, { 'example/api': [], 'example/web': [] })
  const now = async () => {
    await session.look()
    await session.askGitHub()
    const { changes: [change] } = session.found
    const { title, text } = approvalOf(change)
    return { lines: linesOf(session.found), loose: looseIn(session.found), approval: [title, text], next: nextIn(session.found), isFinished: change.isFinished }
  }
  const both = [['api main run login.js in original', 'web main run form.js in original']]
  const onlyHere = '1 commit is only on this computer. For a pull request, move it to a branch first.'
  assert.deepEqual(await now(), { lines: both, loose: [], approval: ['Approved by Codex', 'Exactly as it is now.'], next: ['Push web', onlyHere], isFinished: false })
  write(web, 'form.js', 'y\n')
  git(web, 'commit', '-qa', '--amend', '-m', 'Show another form')
  const changed = ['Changed after the approval', 'Codex approved an older version of web.']
  assert.deepEqual(await now(), { lines: both, loose: [], approval: changed, next: ['Push web', onlyHere], isFinished: false })
  // As after a pull that puts it behind what somebody else pushed.
  const mine = headOf(web)
  git(web, 'reset', '-q', '--hard', 'HEAD~1')
  commit(web, { 'theirs.js': 'x\n' })
  push(web, 'main')
  git(web, 'cherry-pick', mine)
  assert.deepEqual(await now(), { lines: both, loose: [], approval: changed, next: ['Push web', onlyHere], isFinished: false })
  push(web, 'main')
  assert.deepEqual(await now(), { lines: both, loose: [], approval: changed, next: ['On main', 'In every repository.'], isFinished: true })
})

test('when somebody writes approved work again that was pushed, it says where the approved version is', async () => {
  const folder = manyRepos('api', 'web')
  const [api, web] = ['api', 'web'].map((name) => join(folder, name))
  const { approve } = newTaskIn(folder, ['api', 'web'])
  commit(api, { 'login.js': 'x\n' })
  const first = commit(web, { 'form.js': 'x\n' })
  const approved = commit(web, { 'button.js': 'x\n' })
  approve('api', 'web')
  for (const repo of [api, web]) push(repo, 'main')
  const session = openSession(folder, { 'example/api': [], 'example/web': [] })
  const now = async () => {
    await session.look()
    await session.askGitHub()
    const { changes: [change] } = session.found
    return { lines: linesOf(session.found), loose: looseIn(session.found), approval: approvalOf(change).text, next: nextIn(session.found)[0], isFinished: change.isFinished }
  }
  const lines = [['api main run login.js in original', 'web main run button.js,form.js in original']]
  const pushed = { lines, loose: [], approval: 'Exactly as it is now.', next: 'On main', isFinished: true }
  assert.deepEqual(await now(), pushed)
  write(web, 'button.js', 'y\n')
  git(web, 'commit', '-qa', '--amend', '-m', 'Show another button')
  const again = { lines, loose: [], approval: "The version of web that Codex approved is on origin/main, and not what's here now.", next: 'Push web', isFinished: false }
  assert.deepEqual(await now(), again)
  // Also after somebody else pushed more, and with something new on top.
  const mine = headOf(web)
  git(web, 'reset', '-q', '--hard', approved)
  commit(web, { 'theirs.js': 'x\n' })
  push(web, 'main')
  git(web, 'reset', '-q', '--hard', mine)
  commit(web, { 'later.js': 'x\n' })
  assert.deepEqual(await now(), { ...again, loose: ['web later.js'] })
  // Only behind, it's nothing new, whatever came with it.
  git(web, 'reset', '-q', '--hard', first)
  assert.deepEqual(await now(), pushed)
  commit(web, { 'later.js': 'x\n' })
  assert.deepEqual(await now(), { ...pushed, loose: ['web later.js'] })
  // Once it's pushed, the first version isn't anywhere anymore.
  git(web, 'reset', '-q', '--hard', mine)
  push(web, 'main')
  assert.deepEqual(await now(), { ...pushed, approval: 'Codex approved an older version of web.' })
})

test("approved work that's gone keeps the change from looking approved or done", async () => {
  const folder = manyRepos('api', 'web')
  const [api, web] = ['api', 'web'].map((name) => join(folder, name))
  const { approve } = newTaskIn(folder, ['api', 'web'])
  commit(api, { 'login.js': 'x\n' })
  const approved = commit(web, { 'form.js': 'x\n' })
  approve('api', 'web')
  push(api, 'main')
  git(web, 'reset', '-q', '--hard', 'HEAD~1')
  const session = openSession(folder, { 'example/api': [], 'example/web': [] })
  const now = async () => {
    await session.look()
    await session.askGitHub()
    const { changes: [change] } = session.found
    return [approvalOf(change).text, nextIn(session.found)[0], change.isFinished]
  }
  assert.deepEqual(await now(), ["What Codex approved in web isn't here anymore.", "Can't find the approved work in web anymore", false])
  // It's on a branch now, as for a pull request. That's the same commit.
  git(web, 'branch', 'form', approved)
  assert.deepEqual(await now(), ['Exactly as it is now.', 'Open a pull request for web', false])
  assert.deepEqual(linesOf(session.found), [['api main run login.js in original', 'web form run form.js']])
})

test("says where it went when that isn't the usual place", async () => {
  const folder = manyRepos('api')
  const api = join(folder, 'api')
  git(api, 'remote', 'add', 'me', 'https://github.com/me/api.git')
  git(api, 'switch', '-qc', 'develop')
  push(api, 'develop')
  const base = headOf(api)
  const id = commit(api, { 'login.js': 'x\n' })
  saveRun({ workspace: folder, goal: 'current-branch', status: 'approved', start: { repos: { api: { head: base, branch: 'develop', changes: {} } } }, rounds: [{ number: 1, result: 'approved', commits: [{ repo: 'api', id, branch: 'develop', base }] }] })
  const session = openSession(folder, { 'example/api': [], 'me/api': [] })
  await session.look()
  await session.askGitHub()
  const now = async () => {
    const { changes: [{ parts: [part] }] } = await session.look()
    return [part.into, part.isMerged, notesOf(part, [part])[0].text, nextIn(session.found)[0]]
  }
  assert.deepEqual(await now(), ['develop', false, '1 commit not pushed', 'Push api'])
  git(api, 'update-ref', 'refs/remotes/me/develop', id)
  git(api, 'branch', '-q', '--set-upstream-to=me/develop')
  assert.deepEqual(await now(), ['me/develop', true, 'Pushed to me/develop', 'On me/develop'])
  git(api, 'branch', '-q', '--unset-upstream')
  push(api, 'develop')
  assert.deepEqual(await now(), ['develop', true, 'Pushed to develop', 'On develop'])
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
  assert.deepEqual([approvalOf(change).tone, approvalOf(change).text], ['neutral', "api has earlier commits that aren't part of it."])
})
