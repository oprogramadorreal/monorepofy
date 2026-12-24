// The first and the last moments of a change, when there's nothing to see in its repositories.
import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { describe } from '../src/descriptions.mjs'
import { approvalOf, nextOf, notesOf, viewOf, whereOf } from '../src/view.mjs'
import { commit, git, manyRepos, newFolder, newRepo, newTask, openSession, pull, push, saveRun, write } from './helpers.mjs'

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
  git(at('payroll'), 'update-ref', '-d', 'refs/remotes/origin/pay')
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
  // Somebody took it back. The branch is still where they pushed it.
  git(payroll, 'reset', '-q', '--hard', 'HEAD~1')
  push(payroll, 'main')
  assert.equal((await next())[0], 'Open a pull request for payroll')
  git(payroll, 'update-ref', '-d', 'refs/remotes/origin/pay')
  assert.equal((await next())[0], "Can't find pay in payroll anymore")
})

test('a branch that somebody only deleted here is still on the remote', async () => {
  const { at, pulls, session, next } = await newPay()
  const payroll = at('payroll')
  const onRemote = (name) => `refs/remotes/${name}/pay`
  const head = git(payroll, 'rev-parse', 'pay')
  git(payroll, 'switch', '-q', 'main')
  git(payroll, 'branch', '-qD', 'pay')
  const there = ['Open a pull request for payroll', 'Do it on GitHub, or ask the agent.']
  const lost = "Can't find pay in payroll anymore"
  assert.deepEqual(await next(), there)
  assert.equal(session.found.changes.length, 1)
  const [part] = session.found.changes[0].parts
  assert.deepEqual([part.repo, part.files.map(({ path }) => path), part.commits.length, notesOf(part, []).map(({ text }) => text), whereOf(part)], ['payroll', ['pay.js'], 1, ['Only on origin/pay'], 'Not on this computer'])
  // That's from an earlier pull request, and nobody deleted it there.
  for (const state of ['merged', 'closed']) {
    pulls['example/payroll'] = [pull({ number: 9, state, branch: 'pay', head, from: 'example/payroll', endedAt: 1000 })]
    assert.equal((await next())[0], lost)
  }
  pulls['example/payroll'] = []
  assert.deepEqual(await next(), there)
  // Everybody has it already.
  const start = git(payroll, 'rev-parse', 'main')
  git(payroll, 'update-ref', 'refs/remotes/origin/main', head)
  assert.equal((await next())[0], lost)
  git(payroll, 'update-ref', 'refs/remotes/origin/main', start)
  // Somebody can have pushed it to their own copy. Somebody else's only has the same name.
  git(payroll, 'update-ref', '-d', onRemote('origin'))
  git(payroll, 'remote', 'add', 'mine', 'https://github.com/me/payroll.git')
  git(payroll, 'update-ref', onRemote('mine'), head)
  pulls['me/payroll'] = []
  assert.equal((await next())[0], lost)
  git(payroll, 'update-ref', '-d', onRemote('mine'))
  git(payroll, 'update-ref', '--create-reflog', '-m', 'update by push', onRemote('mine'), head)
  assert.deepEqual([await next(), notesOf(session.found.changes[0].parts[0], []).map(({ text }) => text)], [there, ['Only on mine/pay']])
})

test('a branch on the remote is only what is left of one that has no other name here', async () => {
  const { at, session, next } = await newPay()
  const payroll = at('payroll')
  const cards = () => session.found.changes.map(({ parts }) => parts.map(({ repo, branch }) => `${repo} ${branch}`))
  // On top of it, there's something else.
  git(payroll, 'switch', '-qc', 'more')
  commit(payroll, { 'more.js': 'x\n' })
  git(payroll, 'branch', '-qD', 'pay')
  assert.equal((await next())[0], 'Open a pull request for payroll')
  assert.deepEqual(cards(), [['payroll pay', 'api pay', 'web pay'], ['payroll more']])
  // And this is the same branch, also when it goes on.
  git(payroll, 'branch', '-q', 'pay', 'origin/pay', '--no-track')
  git(payroll, 'switch', '-q', 'pay')
  git(payroll, 'branch', '-qD', 'more')
  git(payroll, 'branch', '-qm', 'pay', 'salaries')
  for (const file of ['', 'more.js']) {
    if (file) commit(payroll, { [file]: 'x\n' })
    assert.equal((await next())[0], "Can't find pay in payroll anymore")
    assert.deepEqual(cards(), [['payroll pay', 'api pay', 'web pay'], ['payroll salaries']])
  }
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

test("what's left here of a branch after the merge is only new work when its pull request didn't have all of it", async () => {
  const folder = manyRepos('web')
  const web = join(folder, 'web')
  const idOf = (name) => git(web, 'rev-parse', name)
  const start = idOf('main')
  git(web, 'switch', '-qc', 'login')
  commit(web, { 'login.js': 'x\n' }, 'Add a login')
  const head = commit(web, { 'form.js': 'x\n' }, 'Add a form')
  push(web, 'login')
  // Somebody else works on main, and then the pull request gets there as one commit. After that, they took it back.
  git(web, 'switch', '-q', '--detach', 'main')
  const newer = commit(web, { 'other.js': 'x\n' })
  git(web, 'merge', '-q', '--squash', 'login')
  const mergedAs = commit(web, {}, 'Add a login (#7)')
  git(web, 'revert', '--no-edit', mergedAs)
  const without = idOf('HEAD')
  const look = async (doIt, { main = newer, state = 'merged' } = {}) => {
    git(web, 'switch', '-qC', 'login', head)
    git(web, 'update-ref', 'refs/remotes/origin/main', main)
    doIt()
    const session = openSession(folder, { 'example/web': [pull({ number: 7, repo: 'example/web', from: 'example/web', branch: 'login', head, baseHead: start, state, endedAt: Date.now(), mergedAs: state === 'merged' ? mergedAs : null })] })
    await session.look()
    await session.askGitHub()
    return session.found.changes[0]
  }
  const after = async (...how) => {
    const change = await look(...how)
    git(web, 'reset', '-q', '--hard')
    return change && [nextOf(change).title, ...notesOf(change.parts[0], change.parts).map(({ text }) => text)]
  }
  const onto = (commit) => () => git(web, 'rebase', '-q', commit)
  const withMain = (commit) => () => git(web, 'merge', '-q', '--no-edit', commit)
  const sayItBetter = () => git(web, 'commit', '-q', '--amend', '-m', 'Add a better form')
  // Nobody pushed any of this, and there's nothing in it that isn't merged.
  for (const [doIt, main] of [[() => {}], [onto(newer)], [sayItBetter], [withMain(newer)], [onto(newer), mergedAs], [withMain(mergedAs), mergedAs]]) assert.deepEqual(await after(doIt, { main }), ['Merged'], String(doIt))
  assert.equal((await after(onto(newer), { state: 'closed' }))[0], 'Closed')
  // Here, there is: another form, one more file, and something that somebody did in the middle of a merge.
  const another = () => { onto(newer)(); write(web, 'form.js', 'y\n'); git(web, 'commit', '-qa', '--amend', '-m', 'Add a form') }
  const more = () => { onto(newer)(); commit(web, { 'more.js': 'x\n' }) }
  const inside = () => { git(web, 'merge', '-q', '--no-commit', newer); commit(web, { 'form.js': 'y\n', 'other.js': 'y\n' }) }
  for (const doIt of [another, more, inside]) assert.equal((await after(doIt))[0], 'Open a pull request for web', String(doIt))
  assert.equal((await after(() => { onto(newer)(); write(web, 'form.js', 'y\n') }))[0], "Commit what's left in web")
  // And here somebody wants it back, or starts again.
  assert.equal((await after(() => { git(web, 'reset', '-q', '--hard', without); git(web, 'cherry-pick', `${start}..${head}`) }, { main: without }))[0], 'Open a pull request for web')
  assert.equal(await after(() => git(web, 'reset', '-q', '--hard', mergedAs), { main: mergedAs }), undefined)

  // What counts for the approval is what was merged.
  const approved = async (id, doIt = onto(newer)) => {
    let version = id
    const change = await look(() => {
      doIt()
      version ??= idOf('login')
      saveRun({ id: 'login', workspace: folder, status: 'approved', rounds: [{ number: 1, result: 'approved', commits: [{ repo: 'web', branch: 'login', id: version, base: idOf(`${version}~2`) }] }] })
    })
    const { title, text } = approvalOf(change)
    return [nextOf(change).title, title, text]
  }
  assert.deepEqual(await approved(head), ['Merged', 'Approved by Codex', 'Exactly as it is now.'])
  // Here, it can still be as it was before somebody added more.
  const older = () => git(web, 'reset', '-q', '--hard', `${head}~1`)
  for (const doIt of [older, () => { older(); sayItBetter() }]) assert.deepEqual(await approved(head, doIt), ['Merged', 'Approved by Codex', 'Here, web has less than that.'], String(doIt))
  assert.deepEqual(await approved(null), ['Merged', 'Changed after the approval', "The version of web that Codex approved is here, and not what's in the pull request."])
})

test("what somebody added to a pull request on GitHub before the merge makes nothing new out of what's here", async () => {
  const folder = manyRepos('web')
  const web = join(folder, 'web')
  const start = git(web, 'rev-parse', 'main')
  git(web, 'switch', '-q', '--detach', 'main')
  const newer = commit(web, { 'other.js': 'x\n' })
  git(web, 'switch', '-qc', 'login', start)
  const here = commit(web, { 'login.js': 'x\n' })
  // There's a button on GitHub that gets what's new on main into a branch. Somebody fetched after that.
  git(web, 'switch', '-q', '--detach', here)
  git(web, 'merge', '-q', '--no-edit', newer)
  const head = git(web, 'rev-parse', 'HEAD')
  for (const [name, id] of [['main', newer], ['login', head]]) git(web, 'update-ref', `refs/remotes/origin/${name}`, id)
  git(web, 'switch', '-q', 'login')
  const look = async () => {
    const session = openSession(folder, { 'example/web': [pull({ number: 7, repo: 'example/web', from: 'example/web', branch: 'login', head, baseHead: newer, state: 'merged', endedAt: Date.now(), isOwn: false })] })
    await session.look()
    await session.askGitHub()
    return session.found.changes.map((change) => nextOf(change).title)
  }
  assert.deepEqual(await look(), ['Merged'])
  // A new branch with that name has nothing to do with it, as long as nobody did anything on it.
  git(web, 'reset', '-q', '--hard', start)
  assert.deepEqual(await look(), [])
})

test("a branch is something else than its pull request once somebody takes out what corrected it", async () => {
  const folder = manyRepos('api')
  const api = join(folder, 'api')
  const start = git(api, 'rev-parse', 'main')
  git(api, 'switch', '-qc', 'deploy')
  commit(api, { 'target.txt': 'production\n', 'deploy.js': 'x\n' }, 'Deploy it')
  const head = commit(api, { 'target.txt': 'staging\n' }, 'Try it first')
  push(api, 'deploy')
  git(api, 'switch', '-q', 'main')
  git(api, 'merge', '-q', '--no-ff', '-m', 'Merge pull request #1', 'deploy')
  push(api, 'main')
  saveRun({ workspace: folder, status: 'approved', rounds: [{ number: 1, result: 'approved', commits: [{ repo: 'api', branch: 'deploy', id: head, base: start }] }] })
  const said = async (message, from = `${head}~1`) => {
    git(api, 'switch', '-qC', 'deploy', from)
    if (message) git(api, 'commit', '-q', '--amend', '-m', message)
    const session = openSession(folder, { 'example/api': [pull({ branch: 'deploy', head, baseHead: start, state: 'merged', endedAt: Date.now(), mergedAs: git(api, 'rev-parse', 'main') })] })
    await session.look()
    await session.askGitHub()
    const [change] = session.found.changes
    return [nextOf(change).title, approvalOf(change).title, approvalOf(change).text]
  }
  // Every commit here was in the pull request too. But what comes out of them wasn't.
  assert.deepEqual(await said('Deploy it now'), ['Open a pull request for api', 'Changed after the approval', "The version of api that Codex approved is in the pull request, and not what's here now."])
  // Without a new commit, it's only from before that. And here, only the words are new.
  assert.deepEqual(await said(null), ['Merged', 'Approved by Codex', 'Here, api has less than that.'])
  assert.deepEqual(await said('Try it on staging first', head), ['Merged', 'Approved by Codex', 'Exactly as it is now.'])
})

test("what's left of a branch isn't all of it only because nothing is different since its start", async () => {
  const folder = manyRepos('api')
  const api = join(folder, 'api')
  const start = git(api, 'rev-parse', 'main')
  git(api, 'switch', '-qc', 'deploy')
  commit(api, { 'target.txt': 'production\n' }, 'Deploy it')
  // Some people do that to run the checks again.
  git(api, 'commit', '-q', '--allow-empty', '-m', 'Try again')
  const head = commit(api, { 'target.txt': 'staging\n' }, 'Try it first')
  push(api, 'deploy')
  saveRun({ workspace: folder, status: 'approved', rounds: [{ number: 1, result: 'approved', commits: [{ repo: 'api', branch: 'deploy', id: head, base: start }] }] })
  const said = async (merge, doIt, about = {}) => {
    git(api, 'switch', '-qC', 'main', start)
    merge()
    push(api, 'main')
    const mergedAs = git(api, 'rev-parse', 'main')
    git(api, 'switch', '-qC', 'deploy', head)
    doIt()
    const session = openSession(folder, { 'example/api': [pull({ branch: 'deploy', head, baseHead: start, state: 'merged', endedAt: Date.now(), mergedAs, ...about })] })
    await session.look()
    await session.askGitHub()
    const [change] = session.found.changes
    return [nextOf(change).title, approvalOf(change).text]
  }
  const less = ['Merged', 'Here, api has less than that.']
  const withMerge = () => git(api, 'merge', '-q', '--no-ff', '-m', 'Merge pull request #1', head)
  const byHand = () => git(api, 'merge', '-q', '--ff-only', head)
  const asOne = () => { git(api, 'merge', '-q', '--squash', head); commit(api, {}, 'Deploy it (#1)') }
  const without = () => { git(api, 'reset', '-q', '--hard', 'HEAD~1'); git(api, 'commit', '-q', '--amend', '--allow-empty', '-m', 'Once more') }
  const onTop = () => { git(api, 'merge', '-q', '--no-edit', 'main'); git(api, 'commit', '-q', '--allow-empty', '-m', 'Once more') }
  // Without the first and the last commit, there's nothing to see here at all.
  const nothing = () => { git(api, 'reset', '-q', '--hard', start); git(api, 'commit', '-q', '--allow-empty', '-m', 'Try again') }
  for (const merge of [withMerge, byHand]) {
    assert.deepEqual(await said(merge, without), less, String(merge))
    // GitHub doesn't always say where it started, and then Git can't either.
    assert.deepEqual(await said(merge, without, { baseHead: null }), ['Merged', `api can have more than that. ${less[1]}`], String(merge))
  }
  assert.deepEqual(await said(asOne, nothing), less)
  assert.deepEqual(await said(asOne, onTop), ['Merged', 'Exactly as it is now.'])
})

test('a pull request that somebody changed on GitHub before the merge is merged, also when nobody fetched that', async () => {
  const folder = manyRepos('web')
  const web = join(folder, 'web')
  const start = git(web, 'rev-parse', 'main')
  const again = 'e'.repeat(40)
  /** What GitHub does with the branch: all of it in one commit, together with these files, or each commit by itself. */
  const squash = (files = {}) => (name) => { git(web, 'merge', '-q', '--squash', name); return commit(web, files, `Add ${name}`) }
  const oneByOne = (name) => { git(web, 'cherry-pick', `${start}..${name}`); return git(web, 'rev-parse', 'HEAD') }
  const something = (name) => commit(web, { [`${name}.js`]: 'x\n' })
  const cases = {
    // Somebody took a suggestion there, or a program tidied up. What's here was in it too.
    suggestion: { count: 2, finish: squash({ 'suggestion-1.js': 'y\n' }), had: (own, head) => [...own, head], next: 'Merged' },
    closed: { state: 'closed', had: (own, head) => [...own, head], next: 'Closed' },
    // Somebody had it written again on top of the newest main. It still changes the same.
    rebased: { finish: squash(), had: (own, head) => [head], next: 'Merged' },
    'rebased-all': { count: 2, finish: squash(), had: (own, head) => [again, head], next: 'Merged' },
    'rebased-each': { count: 2, finish: oneByOne, had: (own, head) => [again, head], next: 'Merged' },
    // And here too, after somebody changed it there.
    'both-ways': { count: 2, finish: squash({ 'both-ways-1.js': 'y\n' }), had: (own, head) => [...own, head], then: () => git(web, 'commit', '-q', '--amend', '-m', 'Say it better'), next: 'Merged' },
    // GitHub doesn't always say what was in it.
    'nobody-knows': { finish: squash(), next: 'Merged' },
    // And here is something that wasn't, or can be: one more commit, or a new branch with an old name.
    more: { count: 2, finish: (name) => squash()(`${name}~1`), had: ([first], head) => [first, head], next: 'Open a pull request for web' },
    another: { state: 'closed', had: (own, head) => [head], next: 'Open a pull request for web' },
    'not-sure': { finish: squash({ 'not-sure-1.js': 'y\n' }), next: 'Open a pull request for web' },
    // Nobody did anything on this one yet.
    'new-one': { count: 0, finish: something, had: (own, head) => [head] }
  }
  const [pulls, lists] = [[], new Map()]
  let main = something('before')
  let id
  for (const [name, { count = 1, finish = null, state = 'merged', had, then }] of Object.entries(cases)) {
    git(web, 'switch', '-qc', name, start)
    const own = Array.from({ length: count }, (_, index) => commit(web, { [`${name}-${index + 1}.js`]: 'x\n' }, `Add ${name} ${index + 1}`))
    id ??= own.at(-1)
    if (finish) git(web, 'switch', '-q', '--detach', main)
    const mergedAs = finish?.(name) ?? null
    main = mergedAs ?? main
    const number = pulls.length + 1
    const head = String(number).padStart(40, '0')
    pulls.push(pull({ number, repo: 'example/web', from: 'example/web', branch: name, head, baseHead: start, state, endedAt: Date.now(), mergedAs }))
    lists.set(number, had?.(own, head) ?? null)
    if (then) git(web, 'switch', '-q', name)
    then?.()
  }
  git(web, 'update-ref', 'refs/remotes/origin/main', main)
  git(web, 'switch', '-qC', 'main', start)
  saveRun({ workspace: folder, status: 'approved', rounds: [{ number: 1, result: 'approved', commits: [{ repo: 'web', branch: 'suggestion', id, base: start }] }] })
  const session = openSession(folder, { 'example/web': pulls }, { askCommits: async (some) => some.map(({ number }) => lists.get(number)) })
  await session.look()
  await session.askGitHub()
  const found = new Map(session.found.changes.map((change) => [change.parts[0].branch, change]))
  assert.deepEqual(Object.fromEntries([...found].map(([name, change]) => [name, nextOf(change).title]).sort()), Object.fromEntries(Object.entries(cases).filter(([, { next }]) => next).map(([name, { next }]) => [name, next]).sort()))
  // There's nothing left to do about what only GitHub had. But the reviewer never saw it.
  const { parts } = found.get('suggestion')
  assert.deepEqual([parts[0].pull.number, notesOf(parts[0], parts).map(({ text }) => text)], [1, [`Changed after the approval of ${id.slice(0, 7)}`]])
  const { title, text } = approvalOf(found.get('suggestion'))
  assert.deepEqual([title, text], ['Changed after the approval', "The version of web that Codex approved is here, and not what's in the pull request."])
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
