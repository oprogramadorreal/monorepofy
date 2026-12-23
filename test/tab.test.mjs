import assert from 'node:assert/strict'
import { mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import * as tab from '../src/tab.mjs'
import { asSeen, commit, git, isThere, manyRepos, newFolder, newRepo, newTask, read, write } from './helpers.mjs'

const { readTab } = tab
const shown = { id: 'task:login', parts: ['api\nlogin\n'], part: 'api\nlogin\n', path: 'app.js' }
const writeTab = (folder, what, names) => tab.writeTab(asSeen(folder, names), what)

test('the tab knows what to show, and Git never sees its file', async () => {
  const [folder] = [manyRepos('api')]
  const root = join(folder, 'api')
  const file = await writeTab(root, shown)
  assert.deepEqual({ ...readTab(readFileSync(file, 'utf8')), at: 0 }, { workspace: root, ...shown, at: 0 })
  assert.equal(git(root, 'status', '--porcelain'), '')
  // Pressing the same file again has to be something new for the page.
  const { at } = readTab(readFileSync(file, 'utf8'))
  await new Promise((resolve) => setTimeout(resolve, 5))
  await writeTab(root, shown)
  assert.ok(readTab(readFileSync(file, 'utf8')).at > at)
})

test('a file that anybody could have written is not taken for granted', () => {
  assert.equal(readTab('{'), null)
  assert.equal(readTab('[]'), null)
  assert.equal(readTab(JSON.stringify({ id: 'x' })), null)
  assert.deepEqual(readTab(JSON.stringify({ workspace: 'w', id: 'x', parts: [1, 'a'], part: {}, path: 7, at: 'soon' })), { workspace: 'w', id: 'x', parts: ['a'], part: null, path: null, at: 0 })
})

test('nothing stays behind when Orca deletes a task folder', async () => {
  const folder = manyRepos('api', 'web')
  const root = newTask(folder, 'login', ['api', 'web'])
  assert.equal(await writeTab(root, shown, ['api', 'web']), join(root, 'api', '.orca', 'monorepofy', 'Review.monorepofy'))
  // This is what Orca does, and neither Git nor the computer agrees to it when there's anything left.
  for (const name of ['api', 'web']) git(join(folder, name), 'worktree', 'remove', join(root, name))
  rmSync(join(root, '.orca-task-folder.json'))
  rmdirSync(root)
})

test("in a task folder without repositories, it's in the folder itself", async () => {
  const root = newTask(manyRepos('api'), 'empty', [])
  assert.equal(await writeTab(root, shown), join(root, '.orca', 'monorepofy', 'Review.monorepofy'))
})

const tabFile = '.orca/monorepofy/Review.monorepofy'

test("never writes over what somebody else put there", async () => {
  const ignore = '.orca/monorepofy/.gitignore'
  const ours = (root) => JSON.stringify({ workspace: root, id: 'x', parts: [] })
  const theirs = {
    'in a commit': (root) => void commit(root, { [tabFile]: 'our own review\n', [ignore]: 'notes\n' }),
    // Every press in the panel would change it.
    'in a commit, although it looks like ours': (root) => void commit(root, { [tabFile]: ours(root) }),
    'with another list of what to ignore': (root) => write(root, ignore, 'notes\n'),
    'with another kind of review': (root) => write(root, tabFile, 'our own review\n'),
    // Git would never show it again.
    'with something else in the folder': (root) => write(root, '.orca/monorepofy/notes.txt', 'x\n'),
    'with a file instead of the folder': (root) => write(root, '.orca/monorepofy', 'x\n')
  }
  const everythingIn = (root) => readdirSync(join(root, '.orca'), { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map(({ parentPath, name }) => [name, readFileSync(join(parentPath, name), 'utf8')])
  for (const [about, put] of Object.entries(theirs)) {
    const root = join(manyRepos('api'), 'api')
    put(root)
    const before = everythingIn(root)
    await assert.rejects(writeTab(root, shown), (error) => error.name === 'Problem' && /monorepofy/.test(error.message), about)
    assert.deepEqual([everythingIn(root), about], [before, about])
  }
  // One from another version of the plugin is still ours, and so is what's left after somebody deleted the other file.
  const root = join(manyRepos('api'), 'api')
  write(root, ignore, '# Written by Monorepofy for its review tab.\n/*\n')
  write(root, tabFile, ours(root))
  await writeTab(root, shown)
  assert.equal(readTab(read(root, tabFile)).id, shown.id)
  rmSync(join(root, ignore))
  await writeTab(root, shown)
  assert.equal(git(root, 'status', '--porcelain'), '')
})

test('asks Git each time, because somebody can add the file after it was written', async () => {
  const refuses = (root) => assert.rejects(writeTab(root, { ...shown, id: 'another' }), /Take it out of Git first/)
  const root = join(manyRepos('api'), 'api')
  await writeTab(root, shown)
  git(root, 'add', '-f', tabFile)
  await refuses(root)
  commit(root)
  await refuses(root)
  assert.equal(git(root, 'status', '--porcelain'), '')
  // Whoever started this can have told Git to read questions in another way.
  for (const name of ['GIT_LITERAL_PATHSPECS', 'GIT_GLOB_PATHSPECS', 'GIT_NOGLOB_PATHSPECS']) {
    process.env[name] = '1'
    await refuses(root).finally(() => delete process.env[name])
  }
  // Then it's gone from the folder, and Git still has it.
  rmSync(join(root, '.orca'), { recursive: true })
  await refuses(root)
  git(root, 'rm', '-qr', '--cached', '.orca')
  await writeTab(root, shown)
  // Where nobody cares about capital letters, this would be the same file.
  const blob = git(root, 'hash-object', '-w', 'app.js')
  git(root, 'update-index', '--add', '--cacheinfo', `100644,${blob},.Orca/Monorepofy/review.monorepofy`)
  await refuses(root)
  git(root, 'update-index', '--force-remove', '.Orca/Monorepofy/review.monorepofy')
  await writeTab(root, shown)
  // Somebody can keep Orca's folder in a repository of its own.
  git(join(root, '.orca'), 'init', '-q')
  git(join(root, '.orca'), 'add', '-f', 'monorepofy/Review.monorepofy')
  await refuses(root)
  // When Git doesn't answer, nobody knows.
  const broken = join(manyRepos('api'), 'api')
  writeFileSync(join(broken, '.git/index'), 'not an index')
  await assert.rejects(writeTab(broken, shown), /Git can't say/)
  assert.ok(!isThere(join(broken, '.orca')))
})

test('never writes through a link', async (t) => {
  const [root, elsewhere] = [newFolder(), newFolder()]
  // This kind works for everybody on Windows, and is a plain link everywhere else.
  const link = (path, to = elsewhere) => symlinkSync(to, path, 'junction')
  try {
    link(join(root, '.orca'))
  } catch {
    return t.skip('This computer makes no links.')
  }
  await assert.rejects(writeTab(root, shown), /is a link/)
  assert.deepEqual(readdirSync(elsewhere), [])

  // In a task folder, a repository can be in another folder, and that one can be a link by now.
  const folder = newFolder('shop')
  mkdirSync(join(folder, 'team'))
  for (const name of ['team/api', 'web']) newRepo(join(folder, name))
  newRepo(join(elsewhere, 'api'))
  const task = newTask(folder, 'login', ['team/api', 'web'])
  renameSync(join(task, 'team'), join(newFolder(), 'team'))
  link(join(task, 'team'))
  assert.equal(await writeTab(task, shown, ['team/api', 'web']), join(task, 'web', tabFile))
  assert.ok(!isThere(join(elsewhere, 'api/.orca')))

  // The workspace itself can be one, when somebody opened it that way. But not since the last look.
  const [opened, other] = [join(newFolder(), 'opened'), join(elsewhere, 'api')]
  link(opened, join(folder, 'web'))
  const at = asSeen(opened)
  assert.equal(await tab.writeTab(at, shown), join(opened, tabFile))
  rmSync(opened)
  link(opened, other)
  await assert.rejects(tab.writeTab(at, shown), /isn't the same folder/)
  assert.ok(!isThere(join(other, '.orca')))
})

test("another worktree in the same place isn't what somebody looked at", async () => {
  const folder = manyRepos('api', 'web')
  const api = join(folder, 'api')
  const there = join(folder, 'api-login')
  const add = (branch, path = there) => git(api, 'worktree', 'add', '-qb', branch, path)
  const moveAway = (path) => git(api, 'worktree', 'move', path, join(newFolder(), 'api'))
  const isRefused = async (at, checkout = there) => {
    await assert.rejects(tab.writeTab(at, shown), /isn't the same folder/)
    assert.ok(!isThere(join(checkout, '.orca')))
  }
  add('login')
  const first = asSeen(there)
  // Whatever people and agents do in there, it's still the same one.
  commit(there, { 'login.js': 'x\n' })
  git(there, 'switch', '-qc', 'login-ui')
  write(there, 'new.txt', 'x\n')
  git(api, 'gc', '-q')
  assert.equal(await tab.writeTab(first, shown), join(there, tabFile))
  moveAway(there)
  add('second')
  await isRefused(first)
  // Now Git calls the next one like the one before.
  const second = asSeen(there)
  git(api, 'worktree', 'remove', '--force', there)
  add('third')
  await isRefused(second)
  // And now the folder itself stays too.
  const third = asSeen(there)
  for (const name of readdirSync(there)) rmSync(join(there, name), { recursive: true })
  git(api, 'worktree', 'prune')
  add('fourth')
  await isRefused(third)

  // In a task folder, the file is in one of its checkouts.
  const task = newTask(folder, 'stores', ['api', 'web'])
  const at = asSeen(task, ['api', 'web'])
  assert.equal(await tab.writeTab(at, shown), join(task, 'api', tabFile))
  moveAway(join(task, 'api'))
  add('fifth', join(task, 'api'))
  await isRefused(at, join(task, 'api'))
  // When nobody saw the first one, because Git can't read it, there's still the second.
  assert.equal(await writeTab(task, shown, ['web']), join(task, 'web', tabFile))
})

test("never writes through a link that somebody put where it writes first", async (t) => {
  const root = join(manyRepos('api'), 'api')
  const theirs = write(newFolder(), 'theirs.txt', 'theirs\n')
  await writeTab(root, shown)
  try {
    symlinkSync(theirs, join(root, `${tabFile}.${process.pid}`))
  } catch {
    return t.skip('Windows only lets some people make links to files.')
  }
  await writeTab(root, shown)
  assert.equal(readFileSync(theirs, 'utf8'), 'theirs\n')
})
