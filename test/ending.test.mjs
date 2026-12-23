// The first and the last moments of a change, when there's nothing to see in its repositories.
import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { describe } from '../src/descriptions.mjs'
import { nextOf, notesOf, viewOf } from '../src/view.mjs'
import { commit, git, manyRepos, newFolder, newRepo, newTask, openSession, pull, push, write } from './helpers.mjs'

const NAMES = ['api', 'web']

/** A task in all of these, which an agent has just described. */
async function newLogin(folder, branch = 'login') {
  const task = newTask(folder, branch, NAMES, { id: 'abc' })
  const checkouts = new Map(NAMES.map((name) => [name, { branch, isLoose: false }]))
  await describe({ title: 'Add a login', repositories: [{ name: 'api' }, { name: 'web', after: ['api'] }] }, { folder, task: 'task:abc', by: 'Claude', checkouts })
  return {
    at: (name) => join(task, name),
    /** As Orca does when somebody deletes the workspace. */
    remove({ withBranches = true } = {}) {
      for (const name of NAMES) {
        git(join(folder, name), 'worktree', 'remove', '--force', join(task, name))
        if (withBranches) git(join(folder, name), 'branch', '-qD', branch)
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

/** Three repositories on the same branch in the original folder. Each one waits for the one before, and the first has no pull request. */
async function newPay() {
  const folder = manyRepos('api', 'payroll', 'web')
  const at = (name) => join(folder, name)
  const start = git(at('api'), 'rev-parse', 'main')
  const pulls = { 'example/payroll': [] }
  const names = ['payroll', 'api', 'web']
  for (const [index, name] of names.entries()) {
    git(at(name), 'switch', '-qc', 'pay')
    const head = commit(at(name), { 'pay.js': 'x\n' })
    push(at(name), 'pay')
    if (index) pulls[`example/${name}`] = [pull({ number: index, branch: 'pay', head, baseHead: start, from: `example/${name}` })]
  }
  const say = (said, branches = {}) => describe(said, { folder, task: null, by: 'Claude', checkouts: new Map(names.map((name) => [name, { branch: branches[name] ?? 'pay', isLoose: false }])) })
  await say({ title: 'Pay people', repositories: [{ name: 'payroll' }, { name: 'api', after: ['payroll'] }, { name: 'web', after: ['api'] }] })
  const session = openSession(folder, pulls)
  return {
    at, say, names, pulls, session,
    async next() {
      await session.look()
      await session.askGitHub({ isUrgent: true })
      return nextIn({ changes: session.found.changes.filter(({ title }) => title === 'Pay people') })
    }
  }
}

for (const branch of ['login', 'release']) test(`the pull requests of a task on ${branch} stay one change when its folder is gone`, async () => {
  const folder = manyRepos(...NAMES)
  const { at, remove } = await newLogin(folder, branch)
  const pullOf = (name, number) => pull({ number, branch, head: commit(at(name), { 'login.js': 'x\n' }), baseHead: git(join(folder, name), 'rev-parse', 'main'), from: `example/${name}` })
  const pulls = { 'example/api': [pullOf('api', 1)], 'example/web': [pullOf('web', 2)] }
  const session = openSession(folder, pulls)
  const look = async () => {
    await session.look()
    await session.askGitHub({ isUrgent: true })
    return [session.found.changes.map(({ title, isFinished }) => [title, isFinished]), nextIn(session.found)]
  }
  const first = [[['Add a login', false]], ['Merge api #1 first', 'web waits for it.']]
  assert.deepEqual(await look(), first)
  remove({ withBranches: false })
  assert.deepEqual(await look(), first)
  for (const name of NAMES) git(join(folder, name), 'branch', '-qD', branch)
  assert.deepEqual(await look(), first)
  for (const [one] of Object.values(pulls)) Object.assign(one, { state: 'merged', endedAt: Date.now() + 1000 })
  assert.deepEqual(await look(), [[['Add a login', true]], ['Merged', 'In every repository.']])
})

test("what others need isn't forgotten when its branch is gone", async () => {
  const { at, say, names, session, next } = await newPay()
  assert.deepEqual(await next(), ['Open a pull request for payroll', 'Do it in Source Control, or ask the agent.'])
  git(at('payroll'), 'branch', '-qm', 'pay', 'salaries')
  const lost = ["Can't find pay in payroll anymore", 'api needs it. If it has another name now, or nobody needs it anymore, ask the agent to describe the change again.']
  assert.deepEqual(await next(), lost)
  assert.deepEqual(session.found.changes.map(({ parts }) => parts.map(({ repo, branch }) => `${repo} ${branch}`)), [['payroll pay', 'api pay', 'web pay'], ['payroll salaries']])
  assert.deepEqual(notesOf(session.found.changes[0].parts[0], []).map(({ text }) => text), ["Can't find this branch anymore"])
  // api can be in already. That doesn't mean that payroll is.
  git(at('api'), 'update-ref', 'refs/remotes/origin/main', 'pay')
  assert.deepEqual((await next())[0], lost[0])
  // The agent finds it again.
  await say({ repositories: names.map((name) => ({ name })) }, { payroll: 'salaries' })
  assert.equal((await next())[0], 'Open a pull request for payroll')
  // Or it says that nobody needs it.
  await say({ repositories: [{ name: 'payroll', what: '' }, { name: 'api', after: [] }] })
  assert.deepEqual(await next(), ['Merge api #1 first', 'web waits for it.'])
})

test('an earlier pull request with the same name says nothing about this one', async () => {
  const { at, pulls, session, next } = await newPay()
  git(at('payroll'), 'switch', '-q', 'main')
  git(at('payroll'), 'branch', '-qD', 'pay')
  const merged = { number: 9, state: 'merged', branch: 'pay', head: 'f'.repeat(40), from: 'example/payroll' }
  const { createdAt } = session.descriptions?.[0] ?? { createdAt: Date.now() - 60_000 }
  pulls['example/payroll'] = [pull({ ...merged, endedAt: createdAt - 60_000 })]
  assert.equal((await next())[0], "Can't find pay in payroll anymore")
  pulls['example/payroll'] = [pull({ ...merged, endedAt: Date.now() })]
  assert.deepEqual(await next(), ['Merge api #1 next', 'web waits for it.'])
})

test('a branch that somebody merged and deleted is where it went', async () => {
  const { at, session, next } = await newPay()
  const payroll = at('payroll')
  git(payroll, 'switch', '-q', 'main')
  git(payroll, 'merge', '-q', '--no-ff', '-m', 'Merge it', 'pay')
  git(payroll, 'branch', '-qD', 'pay')
  assert.deepEqual(await next(), ['Push payroll', '2 commits are only on this computer. For a pull request, move them to a branch first.'])
  // Nobody has to see them twice.
  assert.deepEqual(session.found.notOnABranch, [])
  push(payroll, 'main')
  assert.deepEqual(await next(), ['Merge api #1 next', 'web waits for it.'])
  const [part] = session.found.changes[0].parts
  assert.deepEqual([part.repo, part.isMerged, part.files.map(({ path }) => path), notesOf(part, []).map(({ text }) => text)], ['payroll', true, ['pay.js'], ['On main']])
  // Somebody took it back.
  git(payroll, 'reset', '-q', '--hard', 'HEAD~1')
  push(payroll, 'main')
  assert.equal((await next())[0], "Can't find pay in payroll anymore")
})

test("a change can end without knowing what became of something that nobody waits for", async () => {
  const { at, pulls, say, session, next } = await newPay()
  await say({ repositories: [{ name: 'payroll', after: ['web'] }, { name: 'api', after: [] }] })
  git(at('payroll'), 'branch', '-qm', 'pay', 'salaries')
  assert.deepEqual(await next(), ['Merge api #1 first', 'web waits for it.'])
  for (const name of ['api', 'web']) pulls[`example/${name}`] = pulls[`example/${name}`].map((item) => ({ ...item, state: 'merged', endedAt: Date.now() }))
  assert.deepEqual(await next(), ['Merged', 'In api and web. Nobody knows what became of payroll.'])
  assert.deepEqual(viewOf(session.found).finished.map(({ repos }) => repos), [['api', 'web', 'payroll']])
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
