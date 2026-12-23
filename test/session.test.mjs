import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { report } from '../src/report.mjs'
import { nextOf, notesOf, viewOf } from '../src/view.mjs'
import { commit, git, gitHub, isThere, linesOf, manyRepos, newFolder, newRepo, newTask, openSession, orcaProject, pull, saveRun, write } from './helpers.mjs'

test('shows the work of every task, from the original folder and from any of them', async () => {
  const folder = manyRepos('api', 'web')
  const [one, two] = [newTask(folder, 'login', ['api', 'web']), newTask(folder, 'export', ['api', 'web'])]
  commit(join(one, 'api'), { 'login.js': 'x\n' }, 'Add the login')
  write(join(one, 'web'), 'form.js', 'x\n')
  write(join(two, 'web'), 'export.js', 'x\n')
  const expected = [['api login task login.js in task', 'web login task form.js in task'], ['web export task export.js in task']]
  const original = await openSession(folder).look()
  assert.deepEqual(linesOf(original).sort(), expected)
  assert.deepEqual(original.changes.map(({ isHere }) => isHere), [false, false])
  const fromTask = await openSession(one).look()
  assert.deepEqual(linesOf(fromTask).sort(), expected)
  assert.deepEqual(fromTask.changes.map(({ id, isHere }) => [id, isHere]).filter(([, isHere]) => isHere).length, 1)
  assert.deepEqual(fromTask.changes.find(({ isHere }) => isHere).untouched, [])
  assert.deepEqual(fromTask.changes.find(({ isHere }) => !isHere).untouched, ['api'])
})

test("a task only shows its own project, and nothing else from where its repositories are", async () => {
  const folder = manyRepos('api', 'web')
  const elsewhere = manyRepos('lib', 'tools', 'private')
  const shop = orcaProject(folder, { members: [join(folder, 'api'), join(folder, 'web'), join(elsewhere, 'lib'), join(elsewhere, 'tools')] })
  const task = newTask(elsewhere, 'login', ['lib', 'tools'], { project: shop.id })
  write(join(elsewhere, 'private'), 'PRIVATE.txt', 'x\n')
  write(join(folder, 'api'), 'notes.txt', 'x\n')
  write(join(task, 'lib'), 'login.js', 'x\n')
  const lookWith = async (projects) => {
    let asked = []
    const session = openSession(task, {}, { projects: async () => projects, ask: async (wanted) => ((asked = wanted.map(({ slug }) => slug)), { repos: new Map(), missing: [], problem: null }) })
    const found = await session.look()
    await session.askGitHub()
    return { said: report(found), asked: asked.sort(), isTask: found.changes.map(({ isHere }) => isHere) }
  }
  const { said, asked, isTask } = await lookWith([shop])
  assert.match(said, /^# shop\n4 repositories\..*\n\n## In this workspace\n### login\n[^]*login\.js[^]*## Not on a branch yet\n- api: 1 file on main: notes\.txt/)
  assert.doesNotMatch(said, /private/i)
  assert.deepEqual([asked, isTask], [['example/api', 'example/lib', 'example/tools', 'example/web'], [true]])
  // Orca didn't answer.
  const alone = await lookWith(null)
  assert.match(alone.said, /^# login\n2 repositories\./)
  assert.doesNotMatch(alone.said, /private|notes/i)
  assert.deepEqual([alone.asked, alone.isTask], [['example/lib', 'example/tools'], [true]])
})

test('two projects can have the same repository, and each keeps its own tasks', async () => {
  const [one, two] = [manyRepos('api', 'lib'), manyRepos('web')]
  const other = orcaProject(two, { members: [join(two, 'web'), join(one, 'lib')] })
  orcaProject(one)
  const task = newTask(one, 'login', ['lib'], { project: other.id })
  write(join(task, 'lib'), 'login.js', 'x\n')
  const session = openSession(one)
  // It's still work in one of its repositories.
  assert.deepEqual(linesOf(await session.look()), [['lib login task login.js in task']])
  assert.deepEqual([one, two, task].map((folder) => session.hasPlace(folder)), [true, false, false])
  const fromTask = openSession(task)
  assert.deepEqual((await fromTask.look()).project.repos.map(({ name }) => name), ['lib', 'web'])
  assert.deepEqual([one, two, task].map((folder) => fromTask.hasPlace(folder)), [false, true, true])
})

test('in a folder that Orca knows nothing about, the same branch name holds a change together', async () => {
  const folder = manyRepos('api', 'web', 'docs')
  for (const name of ['api', 'web']) {
    git(join(folder, name), 'switch', '-qc', 'login')
    write(join(folder, name), 'login.js', 'x\n')
  }
  write(join(folder, 'docs'), 'loose.md', 'x\n')
  const found = await openSession(folder).look()
  assert.deepEqual(linesOf(found), [['api login name login.js in original', 'web login name login.js in original']])
  assert.deepEqual(found.notOnABranch.map(({ repo, branch }) => [repo, branch]), [['docs', 'main']])
  assert.equal(found.changes[0].isGuess, true)
})

test("where nobody did anything yet, there's nothing to show, except the workspace that's open", async () => {
  const folder = manyRepos('api', 'web')
  const task = newTask(folder, 'search', ['api', 'web'])
  const byHand = join(folder, 'api-export')
  git(join(folder, 'api'), 'worktree', 'add', '-qb', 'export', byHand)
  git(join(folder, 'web'), 'switch', '-qc', 'login')
  const cardsIn = async (opened) => viewOf(await openSession(opened).look()).changes.map(({ title, next }) => `${title}: ${next.title}`)
  assert.deepEqual([await cardsIn(folder), await cardsIn(task), await cardsIn(byHand)], [[], ['search: Nothing changed yet'], ['api-export: Nothing changed yet']])
})

test("a task of Adversarial Collab that just started is in sight before it changes anything, wherever it works", async () => {
  const folder = manyRepos('api', 'web')
  const task = newTask(folder, 'search', ['api', 'web'])
  const over = newTask(folder, 'footer', ['web'])
  saveRun({ workspace: folder, title: 'Cancel an order', createdAt: Date.now() - 1000 })
  saveRun({ workspace: task, title: 'Find orders faster' })
  saveRun({ workspace: over, title: 'A new footer', status: 'stopped' })
  const shownIn = async (opened) => {
    const { changes, waiting } = viewOf(await openSession(opened).look())
    return [changes, waiting].map((all) => all.map(({ title }) => title).sort())
  }
  assert.deepEqual([await shownIn(folder), await shownIn(task)], [[[], ['Cancel an order', 'Find orders faster']], [['Find orders faster'], ['Cancel an order']]])
})

test('commits that are only here stay in sight, whatever is checked out', async () => {
  const folder = manyRepos('api', 'web')
  const api = join(folder, 'api')
  const session = openSession(folder)
  const looseNow = async () => (await session.look()).notOnABranch.map(({ repo, branch, files }) => `${repo} ${branch} ${files.map(({ path }) => path)}`)
  const older = git(api, 'rev-parse', 'main')
  commit(api, { 'forgotten.js': 'x\n' })
  assert.deepEqual(await looseNow(), ['api main forgotten.js'])
  git(api, 'switch', '-qc', 'login', older)
  assert.deepEqual(await looseNow(), ['api main forgotten.js'])
  // Nobody pushed this one either, and it has something that main doesn't.
  git(api, 'switch', '-qc', 'staging')
  commit(api, { 'try.js': 'x\n' })
  assert.deepEqual(await looseNow(), ['api main forgotten.js', 'api staging try.js'])
  git(api, 'switch', '-q', 'login')
  assert.deepEqual(await looseNow(), ['api main forgotten.js', 'api staging try.js'])
  // Once they're on a branch of their own, they aren't loose anymore.
  git(api, 'switch', '-qc', 'export', 'main')
  assert.deepEqual([await looseNow(), linesOf(session.found)], [['api staging try.js'], [['api export name forgotten.js in original']]])
})

test('in a task folder, the branch belongs to the task, whatever its name is', async () => {
  const folder = manyRepos('api', 'web')
  const task = newTask(folder, 'release', ['api', 'web'])
  commit(join(task, 'api'), { 'notes.md': 'x\n' })
  const { changes, notOnABranch } = await openSession(folder).look()
  assert.deepEqual([linesOf({ changes }), notOnABranch], [[['api release task notes.md in task']], []])
})

test("a repository that Git can't read isn't one without changes", async () => {
  const folder = manyRepos('api', 'web')
  rmSync(join(folder, 'web/.git/HEAD'))
  const { quiet, problems } = viewOf(await openSession(folder).look())
  assert.deepEqual([quiet, problems], [['api'], ["Git can't read web. Run git status in it to see why."]])
})

test('a repository can have all of its files in worktrees', async () => {
  const folder = manyRepos('web')
  const api = join(folder, 'api')
  git(folder, 'clone', '-q', '--bare', newRepo(join(newFolder(), 'api')), join(api, '.bare'))
  write(api, '.git', 'gitdir: ./.bare\n')
  git(api, 'config', 'user.name', 'Test')
  git(api, 'config', 'user.email', 'test@example.com')
  for (const name of ['login', 'export']) git(api, 'worktree', 'add', '-qb', name, join(api, name), 'main')
  commit(join(api, 'login'), { 'login.js': 'x\n' })
  write(join(api, 'export'), 'export.js', 'x\n')
  const session = openSession(folder, { 'example/api': [], 'example/web': [] })
  const found = await session.look()
  assert.deepEqual([linesOf(found).sort(), viewOf(found).problems], [[['api export name export.js in worktree'], ['api login name login.js in worktree']], []])
  git(api, 'worktree', 'remove', join(api, 'login'))
  assert.deepEqual(linesOf(await session.look()).sort(), [['api export name export.js in worktree'], ['api login name login.js']])
  // Git doesn't remember anything about the remote of such a clone, unless somebody tells it to.
  git(api, 'config', 'remote.origin.url', 'https://github.com/example/api.git')
  const notesNow = async () => {
    await session.look()
    await session.askGitHub({ isUrgent: true })
    const { parts } = session.found.changes.find(({ parts: [{ branch }] }) => branch === 'login')
    return notesOf(parts[0], parts).map(({ text }) => text)
  }
  assert.deepEqual(await notesNow(), ["Nobody here knows if it's pushed"])
  git(api, 'config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*')
  assert.deepEqual(await notesNow(), ['Not pushed'])
})

test('asks GitHub again sooner while something is moving there', async () => {
  const folder = manyRepos('api', 'web')
  git(join(folder, 'api'), 'switch', '-qc', 'login')
  const head = commit(join(folder, 'api'), { 'login.js': 'x\n' })
  const session = openSession(folder)
  const nextNow = async () => nextOf((await session.look()).changes[0]).title
  // The first answer takes a moment, and that's something else than no answer.
  assert.equal(await nextNow(), 'Asking GitHub about api')
  await session.askGitHub({ now: 1000 })
  assert.equal(await nextNow(), 'No word from GitHub about api')
  const answer = (state) => (session.others.ask = gitHub({ 'example/api': [pull({ branch: 'login', head, checks: { state, failed: [] } })], 'example/web': [] }))
  const asks = async (...times) => {
    const asked = []
    for (const now of times) if (await session.askGitHub({ now })) asked.push(now)
    return asked
  }
  answer('waiting')
  assert.deepEqual(await asks(100_000, 110_000, 121_000), [100_000, 121_000])
  answer('running')
  assert.deepEqual(await asks(142_000, 163_000), [142_000, 163_000])
  answer('passed')
  assert.deepEqual(await asks(184_000, 205_000, 245_000), [184_000, 245_000])
})

test('only reads again what changed, and always notices a branch', async () => {
  const folder = manyRepos('api', 'web')
  const [api, web] = ['api', 'web'].map((name) => join(folder, name))
  const session = openSession(folder)
  await session.look()
  write(api, 'loose.js', 'x\n')
  write(web, 'loose.js', 'x\n')
  assert.equal(session.touch(join(api, 'loose.js')), true)
  assert.equal(session.touch(join(folder, 'notes.txt')), false)
  assert.deepEqual((await session.look({ isWatched: true })).notOnABranch.map(({ repo }) => repo), ['api'])
  // Nobody said anything about this one.
  git(web, 'switch', '-qc', 'login')
  const found = await session.look({ isWatched: true })
  assert.deepEqual([found.notOnABranch.map(({ repo }) => repo), linesOf(found)], [['api'], [['web login name loose.js in original']]])
  const task = newTask(folder, 'export', ['api'])
  write(join(task, 'api'), 'export.js', 'x\n')
  assert.equal((await session.look({ isWatched: true })).changes.length, 2)
})

test('as long as nothing changes, another look starts no program', async (t) => {
  const folder = manyRepos('api', 'web')
  const api = join(folder, 'api')
  const [main, gone] = [git(api, 'rev-parse', 'main'), (letter) => letter.repeat(40)]
  // A branch can have nothing in common with the others.
  git(api, 'switch', '-q', '--orphan', 'pages')
  commit(api, { 'index.html': 'x\n' })
  git(api, 'switch', '-q', 'main')
  // And after a while, Git throws away what isn't on a branch anymore, also when a review was about it.
  const review = (branch, id, base) => [{ number: 1, result: 'approved', commits: [{ repo: 'api', id, branch, base }] }]
  saveRun({ workspace: folder, status: 'approved', rounds: review('login', gone('a'), gone('b')) })
  saveRun({ workspace: folder, goal: 'current-branch', status: 'approved', rounds: review('main', gone('c'), main) })
  const session = openSession(folder, { 'example/api': [], 'example/web': [] })
  await session.look()
  await session.askGitHub()
  await session.look({ isWatched: true })
  // Every Git that starts writes something in here.
  const log = join(newFolder(), 'started.txt')
  process.env.GIT_TRACE = log
  t.after(() => delete process.env.GIT_TRACE)
  await session.look({ isWatched: true })
  assert.equal(isThere(log), false)
  session.touch(write(api, 'loose.js', 'x\n'))
  await session.look({ isWatched: true })
  assert.equal(isThere(log), true)
})

test('still knows every branch after Git put them all in one file', async () => {
  const folder = manyRepos('api', 'web')
  const api = join(folder, 'api')
  git(api, 'switch', '-qc', 'login')
  commit(api, { 'login.js': 'x\n' })
  const session = openSession(folder)
  const before = linesOf(await session.look())
  git(api, 'pack-refs', '--all')
  const found = await session.look({ isWatched: true })
  assert.deepEqual([linesOf(found), viewOf(found).problems], [before, []])
})
