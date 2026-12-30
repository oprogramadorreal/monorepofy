import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'
import { inPlace, placeFor, placesIn } from '../src/where.mjs'
import { git, manyRepos, newFolder, newRepo, newTask, orcaProject, remove } from './helpers.mjs'

const at = (path, name = 'x') => ({ path, name })
const change = (...repos) => ({ pulls: repos.map((name) => ({ repo: `Example/${name}` })) })

test('an agent starts in the project that has the repositories, wherever somebody is', async () => {
  const [shop, other] = [manyRepos('api', 'web'), newRepo(join(newFolder(), 'clock'))]
  const project = orcaProject(shop)
  const workspaces = [at(other, 'clock'), at(shop, 'Shop'), at(join(newFolder(), 'gone'))]
  const places = await placesIn(workspaces, workspaces[0], [project])
  const found = placeFor(change('api', 'web'), places)
  assert.deepEqual([found.name, found.isHere], ['Shop', false])
  assert.deepEqual(inPlace(change('api', 'docs'), found).pulls.map(({ here }) => here && [here.name, here.folder, here.remote]), [['api', join(shop, 'api'), 'origin'], null])
  assert.deepEqual([placeFor(change('clock'), places).isHere, placeFor(change('docs'), places)], [true, null])
})

test('the workspace in front comes first when it has just as much', async () => {
  const shop = manyRepos('api', 'web')
  const task = newTask(shop, 'login', ['api', 'web'])
  const workspaces = [at(shop, 'Shop'), at(task, 'login')]
  const place = placeFor(change('api'), await placesIn(workspaces, workspaces[1], [orcaProject(shop)]))
  assert.deepEqual([place.name, place.repos.get('example/api').folder, place.repos.get('example/api').gitFolder], ['login', join(task, 'api'), join(shop, 'api', '.git')])
})

test('knows a repository by any of its remotes', async () => {
  const shop = manyRepos('api', 'web')
  git(join(shop, 'api'), 'remote', 'add', 'upstream', 'git@github.com:first/api.git')
  const [place] = await placesIn([at(shop)], at(shop), [orcaProject(shop)])
  assert.deepEqual(['first/api', 'example/api'].map((slug) => place.repos.get(slug)?.remote), ['upstream', 'origin'])
  remove(shop)
  assert.deepEqual(await placesIn([at(shop)], at(shop), []), [])
})

test('a folder without a repository of its own does not stop the others', async () => {
  const [empty, shop] = [newFolder('empty'), manyRepos('api')]
  const places = await placesIn([at(empty), at(shop)], at(empty), [orcaProject(shop)])
  assert.deepEqual(places.map(({ folder }) => folder), [shop])
})
