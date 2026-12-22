import assert from 'node:assert/strict'
import { readdirSync, readFileSync, rmdirSync, rmSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { readTab, writeTab } from '../src/tab.mjs'
import { git, manyRepos, newFolder, newTask } from './helpers.mjs'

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
