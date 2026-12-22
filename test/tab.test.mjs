import assert from 'node:assert/strict'
import { readdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { cleanTabs, hasTab, readTab, writeTab } from '../src/tab.mjs'
import { git, isThere, manyRepos, newFolder, newTask, write } from './helpers.mjs'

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

/** What Orca does when somebody deletes a task: the worktrees and its own file go, and what it doesn't know stays. */
function deleteTask(folder, root, names) {
  for (const name of names) git(join(folder, name), 'worktree', 'remove', '--force', join(root, name))
  rmSync(join(root, '.orca-task-folder.json'))
}

test('nothing stays behind when Orca deletes a task folder', async () => {
  const folder = manyRepos('api', 'web')
  const [one, two] = ['one', 'two'].map((name) => newTask(folder, name, ['api', 'web']))
  await writeTab(one, shown)
  await writeTab(two, shown)
  await cleanTabs()
  assert.deepEqual([hasTab(one), hasTab(two)], [true, true])
  deleteTask(folder, one, ['api', 'web'])
  await cleanTabs()
  assert.deepEqual([isThere(one), hasTab(two)], [false, true])
})

test("never takes away somebody else's files", async () => {
  const folder = manyRepos('api')
  const root = newTask(folder, 'kept', ['api'])
  await writeTab(root, shown)
  write(root, '.orca/settings.json', '{}')
  write(root, 'notes.txt', 'mine')
  deleteTask(folder, root, ['api'])
  await cleanTabs()
  assert.deepEqual([readdirSync(root).sort(), readdirSync(join(root, '.orca'))], [['.orca', 'notes.txt'], ['settings.json']])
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
