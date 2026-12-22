// The first and the last moments of a change, when there's nothing to see in its repositories.
import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { describe } from '../src/descriptions.mjs'
import { nextOf, notesOf } from '../src/view.mjs'
import { commit, git, manyRepos, newFolder, newRepo, newTask, openSession, push, write } from './helpers.mjs'

const NAMES = ['api', 'web']

/** A task in all of these, which an agent has just described. */
async function newLogin(folder) {
  const task = newTask(folder, 'login', NAMES, 'abc')
  const checkouts = new Map(NAMES.map((name) => [name, { branch: 'login', isLoose: false }]))
  await describe({ title: 'Add a login', repositories: [{ name: 'api' }, { name: 'web', after: ['api'] }] }, { folder, task: 'task:abc', by: 'Claude', checkouts })
  return {
    at: (name) => join(task, name),
    /** As Orca does when somebody deletes the workspace. */
    remove() {
      for (const name of NAMES) {
        git(join(folder, name), 'worktree', 'remove', '--force', join(task, name))
        git(join(folder, name), 'branch', '-qD', 'login')
      }
      rmSync(task, { recursive: true })
    }
  }
}
const nextIn = ({ changes: [change] }) => {
  const { title, text } = nextOf(change)
  return [title, text]
}
const nobody = { 'example/api': [], 'example/web': [] }

test('what nobody started yet is only a plan', async () => {
  const folder = manyRepos(...NAMES)
  const { at } = await newLogin(folder)
  const session = openSession(folder, nobody)
  await session.look()
  await session.askGitHub()
  assert.deepEqual(nextIn(session.found), ['Nothing changed yet', 'The plan is to change api and web.'])
  write(at('api'), 'login.js', 'x\n')
  assert.equal(nextIn(await session.look())[0], "Commit what's left in api")
  commit(at('api'))
  const { changes: [change] } = await session.look()
  assert.deepEqual([nextOf(change).title, nextOf(change).text], ['Nothing changed in web yet', "It's part of the plan. If that's not needed anymore, ask the agent to take it out."])
  assert.deepEqual(change.parts.map((part) => notesOf(part, change.parts).map(({ text }) => text)), [['Not pushed'], ['Nothing changed yet', 'Waits for api']])
})

test('nothing is left of what somebody threw away', async () => {
  const folder = manyRepos(...NAMES)
  const { remove } = await newLogin(folder)
  const session = openSession(folder, nobody)
  await session.look()
  remove()
  // There can still be pull requests, until GitHub says something else.
  assert.equal(nextIn(await session.look())[0], 'Asking GitHub about api')
  await session.askGitHub()
  assert.deepEqual(session.found.changes, [])
})

test('what somebody merged without a pull request is finished', async () => {
  const folder = newFolder('shop')
  for (const name of NAMES) newRepo(join(folder, name), { url: null })
  const { at } = await newLogin(folder)
  const session = openSession(folder)
  for (const name of NAMES) commit(at(name), { 'login.js': 'x\n' })
  assert.equal((await session.look()).changes[0].isFinished, false)
  git(join(folder, 'api'), 'merge', '-q', '--no-ff', '-m', 'Merge it', 'login')
  const half = (await session.look()).changes[0]
  assert.deepEqual([half.isFinished, half.parts.map(({ isMerged }) => isMerged), notesOf(half.parts[0], half.parts)[0].text], [false, [true, false], 'On main'])
  // As people do who want a straight history.
  commit(join(folder, 'web'), { 'other.js': 'x\n' })
  git(at('web'), 'rebase', '-q', 'main')
  git(join(folder, 'web'), 'merge', '-q', '--ff-only', 'login')
  const found = await session.look()
  assert.deepEqual([found.changes[0].isFinished, ...nextIn(found)], [true, 'On main', 'In every repository.'])
})

test("a branch that only follows the main one isn't finished work", async () => {
  const folder = manyRepos(...NAMES)
  const { at } = await newLogin(folder)
  const [api, web] = NAMES.map((name) => join(folder, name))
  for (const repo of [api, web]) {
    commit(repo, { 'theirs.js': 'x\n' })
    push(repo, 'main')
  }
  git(at('api'), 'merge', '-q', '--ff-only', 'main')
  // Somebody tried something here, and took it back.
  commit(at('web'), { 'try.js': 'x\n' })
  git(at('web'), 'reset', '-q', '--hard', 'main')
  const session = openSession(folder, nobody)
  await session.look()
  await session.askGitHub()
  assert.deepEqual([session.found.changes[0].isFinished, ...nextIn(session.found)], [false, 'Nothing changed yet', 'The plan is to change api and web.'])
})
