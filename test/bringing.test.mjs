import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { bringPull } from '../src/actions.mjs'
import { commit, git, isThere, newFolder, newRemote, newRepo, write } from './helpers.mjs'

/** A repository, and a pull request in it that this computer knows nothing about. It can come from anywhere, as on GitHub. */
function newPull() {
  const folder = newRepo(join(newFolder(), 'api'))
  const { theirs, remote, pushTheirs } = newRemote(folder)
  const start = git(folder, 'rev-parse', 'main')
  git(theirs, 'switch', '-qc', 'theirs')
  commit(theirs, { 'new.js': 'one\n' })
  const head = commit(theirs, { 'new.js': 'two\n' })
  git(theirs, 'push', '-q', 'origin', 'HEAD:refs/pull/7/head')
  git(theirs, 'switch', '-q', 'main')
  // Meanwhile, others go on.
  const baseHead = pushTheirs('main', { 'other.js': 'x\n' })
  return { folder, theirs, remote, start, pull: { number: 7, head, into: 'main', baseHead }, at: { folder, gitFolder: join(folder, '.git'), remote: 'origin' } }
}

/** Everything that somebody could see of a repository: its branches, tags, files, settings, and what it wrote down. */
function everythingIn(folder) {
  const files = readdirSync(join(folder, '.git'), { recursive: true, withFileTypes: true }).filter((item) => item.isFile() && !/[\\/]objects([\\/]|$)/.test(item.parentPath))
  return [git(folder, 'for-each-ref'), git(folder, 'status', '--porcelain', '--branch'), ...files.map((item) => join(item.parentPath, item.name)).sort().map((path) => `${path} ${readFileSync(path, 'latin1')}`)]
}

test('gets exactly the commits of a pull request, and leaves nothing that anybody would see', async () => {
  const { folder, start, pull, at } = newPull()
  // Some people have settings that write down more.
  git(folder, 'config', '--add', 'remote.origin.fetch', '+refs/pull/*/head:refs/remotes/origin/pr/*')
  git(folder, 'config', 'fetch.prune', 'true')
  git(folder, 'config', 'remote.origin.tagOpt', '--tags')
  write(folder, 'mine.js', 'not in a commit\n')
  git(folder, 'status')
  const before = everythingIn(folder)
  assert.deepEqual(await bringPull(at, pull), { state: 'done', text: '', from: start })
  assert.deepEqual(everythingIn(folder), before)
  assert.equal(isThere(join(folder, '.git/FETCH_HEAD')), false)
  assert.equal(git(folder, 'show', `${pull.head}:new.js`), 'two')
  // What others did on main since then isn't a part of it.
  const names = git(folder, 'diff', '--name-only', start, pull.head).split('\n')
  assert.deepEqual([names.includes('new.js'), names.includes('other.js')], [true, false])
})

test('asks nobody for commits that are here already', async () => {
  const { folder, start, pull, at } = newPull()
  await bringPull(at, pull)
  git(folder, 'remote', 'set-url', 'origin', join(folder, 'gone'))
  assert.deepEqual(await bringPull(at, pull), { state: 'done', text: '', from: start })
})

test('says why it could not get them, and never takes other ones instead', async () => {
  const { folder, theirs, pull, at } = newPull()
  git(theirs, 'switch', '-qC', 'theirs', 'main')
  commit(theirs, { 'new.js': 'three\n' })
  git(theirs, 'push', '-qf', 'origin', 'HEAD:refs/pull/7/head')
  assert.deepEqual(await bringPull(at, { ...pull, head: 'a'.repeat(40) }), { state: 'failed', text: 'Somebody pushed to it at the same moment. Try again.' })
  git(folder, 'remote', 'set-url', 'origin', join(folder, 'gone'))
  assert.deepEqual(await bringPull(at, { ...pull, head: 'b'.repeat(40) }), { state: 'failed', text: "origin isn't there, or you have no access to it." })
})

test('says when too little of the history is here', async () => {
  const { remote, pull } = newPull()
  const folder = join(newFolder(), 'api')
  git(newFolder(), 'clone', '-q', '--depth=1', `file://${remote.replaceAll('\\', '/')}`, folder)
  const { state, text } = await bringPull({ folder, gitFolder: join(folder, '.git'), remote: 'origin' }, pull)
  assert.deepEqual([state, /git fetch --unshallow/.test(text)], ['failed', true])
})
