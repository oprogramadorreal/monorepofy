import assert from 'node:assert/strict'
import { mkdirSync, rmSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { canWatch, watchFolders } from '../src/watch.mjs'
import { newFolder, write } from './helpers.mjs'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const skip = !canWatch && 'On Linux the panel looks again instead.'

/** Calls that came until it was quiet for a while. */
async function heard(calls, isDone) {
  for (let i = 0; i < 100 && !isDone(calls); i++) await sleep(50)
  await sleep(400)
  return calls.splice(0)
}

test('tells once about many files, and never about the ones that nobody works on', { skip }, async (t) => {
  const folder = newFolder()
  for (const name of ['src', 'node_modules/lib', '.git/objects/ab', '.orca/monorepofy']) mkdirSync(join(folder, name), { recursive: true })
  const calls = []
  const watcher = watchFolders((paths) => calls.push(paths))
  t.after(() => watcher.close())
  assert.deepEqual(watcher.set([folder]), [folder])
  assert.deepEqual(watcher.set([folder]), [])
  await sleep(200)
  calls.length = 0
  for (const path of ['node_modules/lib/x.js', '.git/objects/ab/cd', '.git/index.lock', '.orca/monorepofy/Review.monorepofy']) write(folder, path, 'x')
  for (let i = 0; i < 20; i++) write(folder, `src/${i}.js`, 'x')
  // Only Git's own ones come and go. This one says which packages the work needs.
  write(folder, 'src/yarn.lock', 'x')
  write(folder, '.git/HEAD', 'x')
  const found = await heard(calls, (all) => all.flat().some((path) => path?.endsWith('HEAD')))
  const paths = new Set(found.flat())
  assert.ok(found.length < 5, `${found.length} calls`)
  for (const path of ['src/19.js', 'src/yarn.lock', '.git/HEAD']) assert.ok(paths.has(join(folder, path)), path)
  assert.deepEqual([...paths].filter((path) => /node_modules[\\/]|objects[\\/]|index\.lock$|monorepofy$/.test(path)), [])
  // Whoever is still busy with it can't start it again.
  watcher.close()
  assert.deepEqual(watcher.set([folder]), [])
})

test('one for a folder and everything in it is enough, except behind a link', { skip }, async (t) => {
  const [folder, elsewhere] = [newFolder(), newFolder()]
  const [inside, linked] = ['api', 'web'].map((name) => join(folder, name))
  mkdirSync(inside)
  symlinkSync(elsewhere, linked, 'junction')
  const watcher = watchFolders(() => {})
  t.after(() => watcher.close())
  assert.deepEqual(watcher.set([inside, folder, linked, folder]), [folder, linked])
  assert.deepEqual(watcher.set([inside]), [inside])
})

test('a deleted folder can be made again, and is watched again', { skip }, async (t) => {
  const folder = join(newFolder(), 'task')
  mkdirSync(folder)
  const calls = []
  const watcher = watchFolders((paths) => calls.push(paths))
  t.after(() => watcher.close())
  watcher.set([folder])
  await sleep(200)
  rmSync(folder, { recursive: true, force: true, maxRetries: 5 })
  await heard(calls, (all) => all.length > 0)
  watcher.set([])
  mkdirSync(folder)
  assert.deepEqual(watcher.set([folder]), [folder])
  await sleep(200)
  calls.length = 0
  write(folder, 'new.js', 'x')
  assert.ok((await heard(calls, (all) => all.length > 0)).length > 0)
})
