import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'
import { placeOf, projectAt } from '../src/project.mjs'
import { git, manyRepos, newFolder, newRepo, newTask, write } from './helpers.mjs'

const reposOf = (project) => Object.fromEntries(project.repos.map(({ name, folder }) => [name, folder]))

test("it's the same project from the original folder and from a task folder", async () => {
  const folder = manyRepos('api', 'web')
  const task = newTask(folder, 'fix-login', ['api', 'web'])
  const original = await projectAt(folder)
  const fromTask = await projectAt(task)
  assert.deepEqual(reposOf(original), { api: join(folder, 'api'), web: join(folder, 'web') })
  assert.deepEqual(reposOf(fromTask), reposOf(original))
  assert.deepEqual([fromTask.folder, fromTask.here, fromTask.isTask], [folder, task, true])
  assert.deepEqual([original.folder, original.here, original.isTask], [folder, folder, false])
})

test('a task with some of the repositories still belongs to the whole project', async () => {
  const folder = manyRepos('api', 'web', 'docs')
  const task = newTask(folder, 'fix-login', ['web'])
  assert.deepEqual(Object.keys(reposOf(await projectAt(task))), ['api', 'docs', 'web'])
})

test("what somebody chose in Orca's project settings wins over what's in the folder", async () => {
  const folder = manyRepos('api', 'web', 'old')
  const elsewhere = newRepo(join(newFolder(), 'shared'))
  const known = [{
    name: 'Shop', folder,
    members: [
      { name: 'API', folder: join(folder, 'api'), remote: 'upstream', base: 'develop', about: 'The backend' },
      { name: 'web', folder: join(folder, 'web'), remote: null, base: null, about: null },
      { name: 'shared', folder: elsewhere, remote: null, base: null, about: null }
    ]
  }]
  const project = await projectAt(folder, known)
  assert.deepEqual([project.name, project.isMultiRepo, project.leftOut], ['Shop', true, ['old']])
  assert.deepEqual(reposOf(project), { api: join(folder, 'api'), shared: elsewhere, web: join(folder, 'web') })
  assert.deepEqual(project.repos[0], { name: 'api', folder: join(folder, 'api'), remote: 'upstream', base: 'develop', about: 'The backend' })
})

test('a repository that is opened on its own belongs to the project that has it', async () => {
  const folder = manyRepos('api', 'web')
  const members = ['api', 'web'].map((name) => ({ name, folder: join(folder, name), remote: null, base: null, about: null }))
  const project = await projectAt(join(folder, 'api'), [{ name: 'Shop', folder, members }])
  assert.deepEqual([project.name, project.folder, project.here], ['Shop', folder, join(folder, 'api')])
  assert.deepEqual((await projectAt(join(folder, 'api'))).repos, [])
})

test('a folder that is a repository can hold others', async () => {
  const folder = newRepo(join(newFolder(), 'shop'))
  newRepo(join(folder, 'client/web'))
  assert.deepEqual(reposOf(await projectAt(folder)), { 'client/web': join(folder, 'client/web'), shop: folder })
})

test('knows which task a worktree belongs to', async () => {
  const folder = manyRepos('api', 'web')
  const task = newTask(folder, 'fix-login', ['api', 'web'], 'abc')
  assert.deepEqual(await placeOf(join(task, 'api')), { kind: 'task', id: 'task:abc', root: task, name: 'fix-login' })
  // Somebody put this one there. Orca knows nothing about it.
  const stranger = join(task, 'stranger')
  git(join(folder, 'api'), 'worktree', 'add', '-qb', 'other', stranger)
  assert.equal((await placeOf(stranger)).kind, 'worktree')
})

test('a broken task file is as good as none', async () => {
  const folder = manyRepos('api', 'web')
  const task = newTask(folder, 'fix-login', ['api', 'web'])
  write(task, '.orca-task-folder.json', '{ "id": ')
  assert.equal((await placeOf(join(task, 'api'))).kind, 'worktree')
  assert.equal((await projectAt(task)).folder, folder)
})
