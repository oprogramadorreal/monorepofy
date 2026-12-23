import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { placeOf, projectAt } from '../src/project.mjs'
import { git, manyRepos, newFolder, newRepo, newTask, orcaProject, orcaProjects, write } from './helpers.mjs'

const reposOf = (project) => Object.fromEntries(project.repos.map(({ name, folder }) => [name, folder]))

test("it's the same project from the original folder and from a task folder", async () => {
  const folder = manyRepos('api', 'web')
  const task = newTask(folder, 'fix-login', ['api', 'web'])
  const original = await projectAt(folder, orcaProjects)
  // Somebody can also open only one of the repositories in it.
  for (const opened of [task, join(task, 'web')]) {
    const fromTask = await projectAt(opened, orcaProjects)
    assert.deepEqual(reposOf(original), { api: join(folder, 'api'), web: join(folder, 'web') })
    assert.deepEqual([fromTask.id, reposOf(fromTask)], [original.id, reposOf(original)])
    assert.deepEqual([fromTask.folder, fromTask.here, fromTask.isTask], [folder, task, true])
  }
  assert.deepEqual([original.folder, original.here, original.isTask], [folder, folder, false])
})

test('a task with some of the repositories still belongs to the whole project', async () => {
  const folder = manyRepos('api', 'web', 'docs')
  const task = newTask(folder, 'fix-login', ['web'])
  assert.deepEqual(Object.keys(reposOf(await projectAt(task, orcaProjects))), ['api', 'docs', 'web'])
})

test("a task with only repositories from elsewhere belongs to its project, and not to the folder that they're in", async () => {
  const folder = manyRepos('api', 'web')
  const elsewhere = manyRepos('lib', 'tools', 'private')
  const shop = orcaProject(folder, { members: [join(folder, 'api'), join(folder, 'web'), join(elsewhere, 'lib'), join(elsewhere, 'tools')] })
  const task = newTask(elsewhere, 'fix-login', ['lib', 'tools'], { project: shop.id })
  const fromTask = await projectAt(task, orcaProjects)
  assert.deepEqual([fromTask.name, fromTask.folder, fromTask.here, fromTask.isTask], [shop.name, folder, task, true])
  assert.deepEqual(reposOf(fromTask), { api: join(folder, 'api'), lib: join(elsewhere, 'lib'), tools: join(elsewhere, 'tools'), web: join(folder, 'web') })
  // Without a word from Orca, nobody knows what else belongs to it. What the task has is all there is.
  const alone = await projectAt(task, [])
  assert.deepEqual([alone.id, alone.folder, alone.here, alone.isTask], [shop.id, task, task, true])
  assert.deepEqual(reposOf(alone), { lib: join(elsewhere, 'lib'), tools: join(elsewhere, 'tools') })
})

test("worktrees that somebody made by hand only bring the folder of their originals along when it's a project in Orca", async () => {
  const folder = manyRepos('api', 'web', 'private')
  const byHand = newFolder('fix-login')
  for (const name of ['api', 'web']) git(join(folder, name), 'worktree', 'add', '-qb', 'fix-login', join(byHand, name))
  const alone = await projectAt(byHand)
  assert.deepEqual([alone.folder, alone.isTask, Object.keys(reposOf(alone))], [byHand, true, ['api', 'web']])
  const known = await projectAt(byHand, [{ id: 'shop', name: 'Shop', folder, members: null }])
  assert.deepEqual([known.name, known.folder, known.here, known.isTask, known.isMultiRepo, Object.keys(reposOf(known))], ['Shop', folder, byHand, true, false, ['api', 'private', 'web']])
})

test("what somebody chose in Orca's project settings wins over what's in the folder", async () => {
  const folder = manyRepos('api', 'web', 'old')
  const elsewhere = newRepo(join(newFolder(), 'shared'))
  const known = [{
    id: 'shop', name: 'Shop', folder,
    members: [
      { name: 'API', folder: join(folder, 'api'), remote: 'upstream', base: 'develop', about: 'The backend' },
      { name: 'web', folder: join(folder, 'web'), remote: null, base: null, about: null },
      { name: 'shared', folder: elsewhere, remote: null, base: null, about: null }
    ]
  }]
  const project = await projectAt(folder, known)
  assert.deepEqual([project.name, project.isMultiRepo, project.leftOut], ['Shop', true, ['old']])
  assert.deepEqual(reposOf(project), { api: join(folder, 'api'), shared: elsewhere, web: join(folder, 'web') })
  assert.deepEqual(project.repos[0], { name: 'api', folder: join(folder, 'api'), remote: 'upstream', base: 'develop', about: 'The backend', checkout: join(folder, 'api'), task: null })
})

/** A project in the folder of another one, with a worktree of one of its repositories. */
function newNested() {
  const shop = newFolder('shop')
  for (const name of ['api', 'lib']) newRepo(join(shop, name))
  const client = join(shop, 'client')
  mkdirSync(client)
  newRepo(join(client, 'web'))
  git(join(shop, 'lib'), 'worktree', 'add', '-qb', 'by-hand', join(client, 'lib'))
  const known = [[shop, ['api', 'lib']], [client, ['web', 'lib']]].map(([folder, names], id) => ({ id: String(id), name: String(id), folder, members: names.map((name) => ({ name, folder: join(folder, name) })) }))
  return { shop, client, known }
}

test('a project in the folder of another one is a project of its own, in whatever order Orca names them', async () => {
  const { shop, client, known } = newNested()
  for (const all of [known, known.toReversed()]) for (const [opened, folder] of [[shop, shop], [client, client], [join(shop, 'api'), shop], [join(shop, 'lib'), shop], [join(client, 'web'), client], [join(client, 'lib'), client]]) {
    const project = await projectAt(opened, all)
    assert.deepEqual([project.folder, project.here, project.isTask, project.leftOut], [folder, opened, false, folder === shop ? ['client/web'] : []], opened)
    assert.deepEqual(reposOf(project), folder === shop ? { api: join(shop, 'api'), lib: join(shop, 'lib') } : { lib: join(client, 'lib'), web: join(client, 'web') })
  }
  // When both have the same repository, it's the closer one.
  const both = known.map((project) => ({ ...project, members: [...project.members, { name: 'web', folder: join(client, 'web') }] }))
  for (const all of [both, both.toReversed()]) assert.equal((await projectAt(join(client, 'web'), all)).folder, client)
})

test('knows where somebody works on each repository from the folder that is open', async () => {
  const [folder, elsewhere] = [manyRepos('api', 'web'), manyRepos('lib')]
  const checkoutsOf = async (opened, known = orcaProjects) => Object.fromEntries((await projectAt(opened, known)).repos.map(({ name, checkout }) => [name, checkout]))
  // The name of a repository is the one of its own folder, whatever is next to it.
  git(join(folder, 'web'), 'worktree', 'add', '-qb', 'stores', join(folder, 'a-new-web'))
  assert.deepEqual(await checkoutsOf(folder), { api: join(folder, 'api'), web: join(folder, 'web') })
  const shop = orcaProject(folder, { members: ['api', 'web'].map((name) => join(folder, name)).concat(join(elsewhere, 'lib')) })
  assert.deepEqual(await checkoutsOf(folder), { api: join(folder, 'api'), lib: join(elsewhere, 'lib'), web: join(folder, 'web') })
  const task = newTask(folder, 'login', ['api'], { project: shop.id })
  assert.deepEqual(await checkoutsOf(task), { api: join(task, 'api'), lib: null, web: null })
  // And which branch a task folder is for, also when somebody goes to another one in it.
  git(join(task, 'api'), 'switch', '-qc', 'something-else')
  assert.deepEqual((await projectAt(task, orcaProjects)).repos[0].task, { branch: 'login' })
})

test('a repository that is opened on its own belongs to the project that has it', async () => {
  const folder = manyRepos('api', 'web')
  const shop = orcaProject(folder)
  const project = await projectAt(join(folder, 'api'), [shop])
  assert.deepEqual([project.name, project.folder, project.here, project.isTask], [shop.name, folder, join(folder, 'api'), false])
  const worktree = join(newFolder(), 'api')
  git(join(folder, 'api'), 'worktree', 'add', '-qb', 'fix-login', worktree)
  const other = await projectAt(worktree, [shop])
  assert.deepEqual([other.folder, other.here, other.isTask, Object.keys(reposOf(other))], [folder, worktree, true, ['api', 'web']])
  assert.deepEqual((await projectAt(join(folder, 'api'))).repos, [])
})

test('a repository that several projects have belongs to the one that it is in the folder of', async () => {
  const folder = manyRepos('api', 'web')
  const other = orcaProject(manyRepos('docs'))
  const known = [{ ...other, members: [...other.members, { name: 'api', folder: join(folder, 'api') }] }, orcaProject(folder)]
  assert.equal((await projectAt(join(folder, 'api'), known)).name, known[1].name)
  assert.equal((await projectAt(join(folder, 'api'), known.toReversed())).id, known[1].id)
  // Somebody made this one by hand in a task folder.
  const task = newTask(folder, 'fix-login', ['web'], { project: other.id })
  git(join(folder, 'api'), 'worktree', 'add', '-qb', 'other', join(task, 'api'))
  for (const all of [known, known.toReversed()]) assert.equal((await projectAt(join(task, 'api'), all)).id, other.id)
})

test('a folder that is a repository can hold others', async () => {
  const folder = newRepo(join(newFolder(), 'shop'))
  newRepo(join(folder, 'client/web'))
  assert.deepEqual(reposOf(await projectAt(folder)), { 'client/web': join(folder, 'client/web'), shop: folder })
})

test('knows which task a worktree belongs to', async () => {
  const folder = manyRepos('api', 'web')
  const task = newTask(folder, 'fix-login', ['api', 'web'], { id: 'abc' })
  assert.deepEqual(await placeOf(join(task, 'api')), { kind: 'task', id: 'task:abc', root: task, name: 'fix-login', project: orcaProject(folder).id })
  // Somebody put this one there. Orca knows nothing about it.
  const stranger = join(task, 'stranger')
  git(join(folder, 'api'), 'worktree', 'add', '-qb', 'other', stranger)
  assert.deepEqual(await placeOf(stranger), { kind: 'worktree', id: `worktree:${stranger}`, root: stranger, name: 'stranger', project: orcaProject(folder).id })
})

test('a broken task file is as good as none', async () => {
  const folder = manyRepos('api', 'web')
  const task = newTask(folder, 'fix-login', ['api', 'web'])
  write(task, '.orca-task-folder.json', '{ "id": ')
  assert.equal((await placeOf(join(task, 'api'))).kind, 'worktree')
  assert.equal((await projectAt(task, orcaProjects)).folder, folder)
})
