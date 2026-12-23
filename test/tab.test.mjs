import assert from 'node:assert/strict'
import { readdirSync, readFileSync, rmdirSync, rmSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { readTab, writeTab } from '../src/tab.mjs'
import { commit, git, manyRepos, newFolder, newTask, read, write } from './helpers.mjs'

const shown = { id: 'task:login', parts: ['api\nlogin\n'], part: 'api\nlogin\n', path: 'app.js' }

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
  assert.equal(await writeTab(root, shown), join(root, 'api', '.orca', 'monorepofy', 'Review.monorepofy'))
  // This is what Orca does, and neither Git nor the computer agrees to it when there's anything left.
  for (const name of ['api', 'web']) git(join(folder, name), 'worktree', 'remove', join(root, name))
  rmSync(join(root, '.orca-task-folder.json'))
  rmdirSync(root)
})

test("in a task folder without repositories, it's in the folder itself", async () => {
  const root = newTask(manyRepos('api'), 'empty', [])
  assert.equal(await writeTab(root, shown), join(root, '.orca', 'monorepofy', 'Review.monorepofy'))
})

test("never writes over what somebody else put there", async () => {
  const tab = '.orca/monorepofy/Review.monorepofy'
  const ignore = '.orca/monorepofy/.gitignore'
  const ours = (root) => JSON.stringify({ workspace: root, id: 'x', parts: [] })
  const theirs = {
    'in a commit': (root) => void commit(root, { [tab]: 'our own review\n', [ignore]: 'notes\n' }),
    // Every press in the panel would change it.
    'in a commit, although it looks like ours': (root) => void commit(root, { [tab]: ours(root) }),
    'with another list of what to ignore': (root) => write(root, ignore, 'notes\n'),
    'with another kind of review': (root) => write(root, tab, 'our own review\n'),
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
  write(root, tab, ours(root))
  await writeTab(root, shown)
  assert.equal(readTab(read(root, tab)).id, shown.id)
  rmSync(join(root, ignore))
  await writeTab(root, shown)
  assert.equal(git(root, 'status', '--porcelain'), '')
})

test('never writes through a link', async (t) => {
  const [root, elsewhere] = [newFolder(), newFolder()]
  try {
    // This kind works for everybody on Windows, and is a plain link everywhere else.
    symlinkSync(elsewhere, join(root, '.orca'), 'junction')
  } catch {
    return t.skip('This computer makes no links.')
  }
  await assert.rejects(writeTab(root, shown), /is a link/)
  assert.deepEqual(readdirSync(elsewhere), [])
})
