import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { lookAt } from '../src/git.mjs'
import { originalOf, readConfig, readRepository } from '../src/repository.mjs'
import { commit, git, newFolder, newRepo, push, write } from './helpers.mjs'

const names = ({ branches }) => branches.map(({ name }) => name)

test('sees the same branches as Git, packed or not', async () => {
  const folder = newRepo(join(newFolder(), 'api'))
  git(folder, 'branch', 'feature/one')
  git(folder, 'pack-refs', '--all')
  git(folder, 'switch', '-qc', 'feature/two')
  const head = commit(folder, { 'new.js': 'x\n' })
  const found = await readRepository(folder)
  assert.deepEqual(names(found), git(folder, 'for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n'))
  assert.equal(found.branch, 'feature/two')
  assert.equal(found.head, head)
  assert.equal(found.branches.find(({ name }) => name === 'feature/one').head, git(folder, 'rev-parse', 'feature/one'))
  assert.equal(found.mainBranch, 'main')
  assert.equal(await found.tipOf('refs/remotes/origin/main'), git(folder, 'rev-parse', 'origin/main'))
})

test('a branch belongs to the folder that has it checked out', async () => {
  const folder = newRepo(join(newFolder(), 'api'))
  const other = join(newFolder(), 'api')
  git(folder, 'worktree', 'add', '-qb', 'task', other)
  const original = await readRepository(folder)
  assert.deepEqual(names(original), ['main'])
  assert.deepEqual(original.worktrees, [{ folder: other, branch: 'task' }])
  const linked = await readRepository(other)
  assert.deepEqual([linked.isLinked, linked.branch, names(linked), linked.mainBranch], [true, 'task', ['task'], 'main'])
  assert.equal(await originalOf(other), folder)
  assert.equal(await originalOf(folder), null)
  // Somebody deleted the folder by hand. Git still has it on its list.
  rmSync(other, { recursive: true, force: true })
  assert.deepEqual((await readRepository(folder)).worktrees, [])
})

test('a worktree without a remote still knows the main branch', async () => {
  const folder = newRepo(join(newFolder(), 'api'), { url: null })
  const other = join(newFolder(), 'api')
  git(folder, 'worktree', 'add', '-qb', 'task', other)
  assert.equal((await readRepository(other)).mainBranch, 'main')
})

test("knows where a branch is in the middle of a rebase, and that it isn't on one when it's detached", async () => {
  const folder = newRepo(join(newFolder(), 'api'))
  git(folder, 'switch', '-qc', 'feature')
  commit(folder, { 'app.js': 'mine\n' })
  git(folder, 'switch', '-q', 'main')
  commit(folder, { 'app.js': 'theirs\n' })
  git(folder, 'switch', '-q', 'feature')
  assert.throws(() => git(folder, 'rebase', '-q', 'main'))
  const during = await readRepository(folder)
  assert.deepEqual([during.busy, during.branch], ['rebase', 'feature'])
  git(folder, 'rebase', '--abort')
  git(folder, 'switch', '-q', '--detach')
  const detached = await readRepository(folder)
  assert.deepEqual([detached.busy, detached.branch, detached.head], [null, null, git(folder, 'rev-parse', 'HEAD')])
})

test("the remote says which branch is the main one, and Orca's settings win over it", async () => {
  const folder = newRepo(join(newFolder(), 'api'))
  git(folder, 'branch', 'develop')
  push(folder, 'develop')
  write(folder, '.git/refs/remotes/origin/HEAD', 'ref: refs/remotes/origin/develop\n')
  assert.equal((await readRepository(folder)).mainBranch, 'develop')
  assert.equal((await readRepository(folder, { base: 'origin/main' })).mainBranch, 'main')
})

test('asks Git when a repository keeps its branches in a way that nobody here knows', async (t) => {
  const folder = newFolder('api')
  try {
    git(folder, 'init', '-qb', 'main', '--ref-format=reftable')
  } catch {
    return t.skip('This Git has only one format.')
  }
  git(folder, 'config', 'user.name', 'Test')
  git(folder, 'config', 'user.email', 'test@example.com')
  git(folder, 'remote', 'add', 'origin', 'https://github.com/example/api.git')
  commit(folder, { 'app.js': 'x\n' })
  git(folder, 'switch', '-qc', 'feature')
  const head = commit(folder, { 'app.js': 'y\n' })
  assert.equal(await readRepository(folder), null)
  const look = await lookAt(folder)
  assert.deepEqual([look.branch, look.head, look.mainBranch, look.remotes[0].name], ['feature', head, 'main', 'origin'])
  assert.deepEqual(names(look), ['feature', 'main'])
})

test('reads a configuration file as Git does', () => {
  const text = `[remote "a \\"b\\""] ; not this
	url = "https://example.com/#x" # nor this
[Branch "feature/x"]
	Merge = refs/heads/\\
main
	flag
`
  assert.deepEqual(readConfig(text), [
    { section: 'remote', name: 'a "b"', key: 'url', value: 'https://example.com/#x' },
    { section: 'branch', name: 'feature/x', key: 'merge', value: 'refs/heads/main' }
  ])
})

test("isn't fooled by a folder without a repository", async () => {
  const folder = newFolder()
  assert.equal(await readRepository(folder), null)
  assert.equal(await lookAt(folder), null)
})
