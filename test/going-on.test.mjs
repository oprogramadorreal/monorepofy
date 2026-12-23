// An agent can go on with other branches while the pull requests of the first ones are still open.
import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { groupWork } from '../src/changes.mjs'
import { approvalOf, cardOf, nextOf, notesOf, reasonOf } from '../src/view.mjs'
import { startServer } from './agents.mjs'
import { commit, git, manyRepos, newTask, openSession, pull, push, saveRun } from './helpers.mjs'
import { described, piece, project, run, TASK, task } from './pieces.mjs'

const open = (number, more = {}) => ({ pull: pull({ number, isOurs: true, ...more }), notInPull: 0, onlyInPull: 0 })
const merged = (number) => open(number, { state: 'merged' })
const here = { place: task() }
const says = (name, branch, after = []) => ({ name, branch, what: `${branch} in ${name}`, after })
const inTask = (more) => described({ title: 'Add a login', task: 'task:login', ...more })

const changesIn = (pieces, descriptions, more = {}) => groupWork({ pieces, project, descriptions, ...more }).changes
const partsOf = ({ parts }) => parts.map(({ repo, branch, how }) => `${repo} ${branch} ${how}`)
const nextIn = (change) => [nextOf(change).title, nextOf(change).text]

test('the branch that an agent named stays in its change while it has a pull request', () => {
  const descriptions = [inTask({ repositories: [says('api', 'login'), says('web', 'login', ['api'])] })]
  const at = (first, second) => changesIn([piece('api', 'login', first), piece('api', 'reset', { ...here, ...second }), piece('web', 'login', { ...here, ...open(2) })], descriptions)
  const [change, ...others] = at(open(1))
  assert.deepEqual([others, partsOf(change), nextIn(change)[0]], [[], ['api login described', 'api reset task', 'web login described'], 'Open a pull request for api on reset'])
  assert.equal(reasonOf(change), 'Claude described api on login and web as one change. api on reset is in the same Orca workspace.')
  assert.deepEqual([cardOf(change).repos, cardOf(change).way], [['api', 'web'], 'api → web'])
  assert.ok(notesOf(change.parts[2], change.parts).some(({ text }) => text === 'Waits for api on login and api on reset'))
  // Nobody said what the second one is for, so web can need it too.
  assert.deepEqual(nextIn(at(merged(1), open(3))[0]), ['Merge api #3 next', 'web waits for it.'])
  // Without an answer from GitHub, it can have one.
  const unknown = { github: 'unknown' }
  assert.deepEqual(nextIn(at(unknown, { ...open(3) })[0])[0], 'No word from GitHub about api on login')
  // Somebody gave the first one up.
  const [now, closed] = at(open(1, { state: 'closed' }), open(3))
  assert.deepEqual([partsOf(now), nextIn(now), partsOf(closed)], [['api reset described', 'web login described'], ['Merge api #3 first', 'web waits for it.'], ['api login name']])
})

test('each pull request waits for the one that it was described with', () => {
  const at = (now, before, work) => {
    const pieces = Object.entries(work).map(([name, more]) => piece(...name.split(' '), more))
    const [change, ...others] = changesIn(pieces, [inTask({ updatedAt: 2, repositories: now, earlier: [{ updatedAt: 1, repositories: before }] })])
    assert.deepEqual(others, [])
    return change
  }
  const login = [says('api', 'login'), says('web', 'login', ['api'])]
  const more = [says('api', 'more'), says('web', 'more', ['api'])]
  const all = (first) => at(more, login, { 'api login': first, 'web login': open(2), 'api more': { ...here, ...open(3) }, 'web more': { ...here, ...open(4) } })
  assert.deepEqual(all(open(1)).parts.map(({ repo, branch, step, what }) => [repo, branch, step, what]), [['api', 'login', 1, 'login in api'], ['api', 'more', 1, 'more in api'], ['web', 'login', 2, 'login in web'], ['web', 'more', 2, 'more in web']])
  assert.deepEqual(nextIn(all(open(1))), ['Merge api #1 and api #3 first', 'web on login and web on more wait for them.'])
  assert.deepEqual(nextIn(all(merged(1))), ['Merge api #3 and web #2 next', 'web on more waits for api on more.'])
  // This time, web goes first.
  const turned = at([says('api', 'more', ['web']), says('web', 'login')], login, { 'api login': open(1), 'web login': { ...here, ...open(2) }, 'api more': { ...here, ...open(3) } })
  assert.deepEqual([partsOf(turned), cardOf(turned).way, nextIn(turned)], [['api login described', 'web login described', 'api more described'], 'api → web → api', ['Merge api #1 first', 'web and api on more wait for it.']])
  // About the same two, only the newest word counts.
  const both = { 'api login': open(1), 'web login': { ...here, ...open(2) } }
  assert.equal(nextIn(at([says('api', 'login'), says('web', 'login')], login, both))[0], 'api #1 and web #2 are ready to merge')
  assert.equal(nextIn(at([says('api', 'login', ['web']), says('web', 'login')], login, both))[0], 'Merge web #2 first')
  // Without a pull request, the first branch is most likely a part of the second one, or nobody needs it anymore. But
  // when GitHub doesn't answer, nobody knows that.
  const left = (more_) => at(more, login, { 'api more': { ...here, ...open(3) }, 'web login': open(2), 'web more': { ...here, ...open(4) }, ...more_ })
  assert.deepEqual(partsOf(left()), ['api more described', 'web login described', 'web more described'])
  assert.deepEqual(nextIn(left({ 'api login': { isAway: true, isEmpty: true, files: [], commits: [], github: 'unknown' } })), ['No word from GitHub about api on login', "So nobody knows whether there's a pull request."])
})

test('something else in the same task folder is a change of its own', () => {
  const descriptions = [
    inTask({ id: 'reset', title: 'Reset a password', updatedAt: 2, repositories: [says('api', 'reset')] }),
    inTask({ id: 'login', repositories: [says('api', 'login'), says('web', 'login', ['api'])] })
  ]
  const reset = piece('api', 'reset', here)
  const web = piece('web', 'login', { ...here, ...open(2) })
  // Nobody said what docs and shared are for, but they have the branch of one of them.
  const pieces = [piece('api', 'login', open(1)), reset, piece('docs', 'login', here), piece('shared', 'reset', here), web]
  const [first, second, ...others] = changesIn(pieces, descriptions)
  assert.deepEqual([first.title, partsOf(first), second.title, partsOf(second), others], ['Reset a password', ['api reset described', 'shared reset task'], 'Add a login', ['api login described', 'docs login task', 'web login described'], []])
  // The other branch isn't what web needs.
  const lost = changesIn([reset, web], descriptions).find(({ title }) => title === 'Add a login')
  assert.deepEqual([partsOf(lost), nextIn(lost)[0]], [['api login described', 'web login described'], "Can't find login in api anymore"])
  // Each review belongs to the pull requests that it was about.
  const review = (id, status, branch, repos) => run({ id, status, folder: TASK, title: id, rounds: [{ number: 1, result: status === 'approved' ? status : null, commits: repos.map((repo) => ({ repo, id: 'h', branch, base: 'b' })) }] })
  const runs = [review('second', 'running', 'reset', ['api']), review('first', 'approved', 'login', ['api', 'web'])]
  assert.deepEqual(changesIn([piece('api', 'login', open(1, { head: 'h' })), reset, piece('web', 'login', { ...here, ...open(2, { head: 'h' }) })], descriptions, { runs }).map((change) => [change.title, change.run.id, approvalOf(change)?.text]), [['Reset a password', 'second', undefined], ['Add a login', 'first', 'Exactly as it is now.']])
})

test("a task folder can have something else checked out, and that isn't what became of its own branch", () => {
  const descriptions = [
    inTask({ id: 'export', title: 'Export a list', task: 'task:export', updatedAt: 2, repositories: [says('web', 'export')] }),
    inTask({ id: 'login', repositories: [says('api', 'login'), says('web', 'login', ['api'])] })
  ]
  const there = { place: task('export') }
  const next = ({ title, parts }) => [title, parts.map(({ repo, branch }) => `${repo} ${branch}`).join(', ')]
  // The agent can have opened the pull request of web, or a program did.
  for (const isOwn of [true, false]) {
    const its = open(2, { branch: 'login', isOwn })
    // Somebody looks at it in the folder of the other task.
    const look = (...more) => changesIn([piece('api', 'login', { ...here, ...open(1) }), piece('web', 'look', { ...there, ...its }), ...more], descriptions).map(next)
    assert.deepEqual(look(), [['Add a login', 'api login, web look']])
    assert.deepEqual(look(piece('web', 'login', { ...here, ...its })), [['Add a login', 'api login, web login']])
    assert.deepEqual(look(piece('web', 'login', its)), [['Add a login', 'api login, web login']])
    assert.deepEqual(look(piece('web', 'export')), [['Export a list', 'web export'], ['Add a login', 'api login, web look']])
    // The branch of the other one has another name now. Nobody said anything about that one.
    assert.deepEqual(changesIn([piece('api', 'login', { ...here, ...open(1) }), piece('web', 'login', { ...here, ...its }), piece('web', 'csv', there)], descriptions).map(next), [['Export a list', 'web csv'], ['Add a login', 'api login, web login']])
  }
})

test('a repository that somebody took out is out with everything that it had before', () => {
  const descriptions = [inTask({ updatedAt: 2, repositories: [says('web', 'login')], without: ['api'], earlier: [{ updatedAt: 1, repositories: [says('api', 'login'), says('web', 'login', ['api'])] }] })]
  const changes = changesIn([piece('api', 'login', open(1)), piece('web', 'login', { ...here, ...open(2) })], descriptions)
  assert.deepEqual(changes.map((change) => [partsOf(change), nextIn(change)[0]]), [[['web login described'], 'web #2 is ready to merge'], [['api login name'], 'api #1 is ready to merge']])
})

/** Two repositories in a task folder, with an agent that works there. */
function newWork() {
  const folder = manyRepos('api', 'web')
  const root = newTask(folder, 'login', ['api', 'web'])
  const pulls = { 'example/api': [], 'example/web': [] }
  const session = openSession(folder, pulls)
  const { call } = startServer(root, pulls)
  let last = 0
  return {
    root, pulls, call, session,
    say: (title, ...repositories) => call('describe_change', { ...(title && { title }), repositories }),
    /** `as` is the name on GitHub. For another one than here, this is what Orca leaves in a workspace for a pull request. */
    openPull(name, branch, as = branch) {
      const repo = join(root, name)
      if (git(repo, 'branch', '--show-current') !== branch) git(repo, 'switch', '-qc', branch, '--no-track', 'main')
      const head = commit(repo, { [`${branch}.js`]: 'x\n' })
      push(repo, branch, as)
      if (as !== branch) for (const [key, value] of Object.entries({ base: head, remote: 'origin', merge: `refs/heads/${as}` })) git(repo, 'config', `branch.${branch}.${key}`, value)
      pulls[`example/${name}`].push(pull({ number: ++last, branch: as, head, baseHead: git(repo, 'rev-parse', 'main'), from: `example/${name}`, repo: `example/${name}`, url: `https://github.com/example/${name}/pull/${last}`, createdAt: Date.now() }))
    },
    merge(...numbers) {
      for (const item of Object.values(pulls).flat()) if (numbers.includes(item.number)) Object.assign(item, { state: 'merged', endedAt: Date.now() + 1000 })
    },
    /** As Orca does when somebody deletes the workspace. */
    removeTask() {
      for (const name of ['api', 'web']) {
        const repo = join(folder, name)
        git(repo, 'worktree', 'remove', '--force', join(root, name))
        for (const branch of git(repo, 'for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n')) if (branch !== 'main') git(repo, 'branch', '-qD', branch)
      }
      rmSync(root, { recursive: true })
    },
    async look() {
      await session.look()
      await session.askGitHub({ isUrgent: true })
      return Object.fromEntries(session.found.changes.map((change) => [change.title, [change.parts.map((part) => `${part.repo} #${part.pull?.number}`).join(', '), nextOf(change).title]]))
    }
  }
}
const [api, web] = [{ name: 'api', what: 'x' }, { name: 'web', what: 'x', after: ['api'] }]

test('an agent goes from one thing to the next in the same task folder', async () => {
  const { say, openPull, merge, removeTask, look, call } = newWork()
  for (const name of ['api', 'web']) openPull(name, 'login')
  await say('Add a login', api, web)
  const login = ['api #1, web #2', 'Merge api #1 first']
  assert.deepEqual(await look(), { 'Add a login': login })
  openPull('api', 'reset')
  assert.deepEqual(await look(), { 'Add a login': ['api #1, api #3, web #2', 'Merge api #1 and api #3 first'] })
  assert.match(await say('Reset a password', api), /^### Reset a password/m)
  assert.deepEqual(await look(), { 'Reset a password': ['api #3', 'api #3 is ready to merge'], 'Add a login': login })
  openPull('web', 'reset')
  await say('Reset a password', web)
  const reset = ['api #3, web #4', 'Merge api #3 first']
  assert.deepEqual(await look(), { 'Reset a password': reset, 'Add a login': login })
  assert.match(await call('related_pull_requests'), /api#3 \(this one\)\n2\. example\/web#4/)
  assert.match(await call('related_pull_requests', { change: 'Add a login' }), /api#1 \(this one\)\n2\. example\/web#2/)
  removeTask()
  assert.deepEqual(await look(), { 'Reset a password': reset, 'Add a login': login })
  merge(1, 3)
  assert.deepEqual(await look(), { 'Reset a password': ['api #3, web #4', 'Merge web #4 now'], 'Add a login': ['api #1, web #2', 'Merge web #2 now'] })
  merge(2, 4)
  assert.deepEqual(await look(), { 'Reset a password': ['api #3, web #4', 'Merged'], 'Add a login': ['api #1, web #2', 'Merged'] })
})

test('a branch that has another name on GitHub stays in its change, also after somebody deleted it here', async () => {
  const { pulls, say, openPull, merge, removeTask, look } = newWork()
  openPull('api', 'login')
  openPull('web', 'login', 'add-a-login')
  await say('Add a login', api, web)
  const both = { 'Add a login': ['api #1, web #2', 'Merge api #1 first'] }
  assert.deepEqual(await look(), both)
  removeTask()
  assert.deepEqual(await look(), both)
  // Nobody hears about somebody else's without asking for it by its name.
  pulls['example/web'][0].isOwn = false
  assert.deepEqual(await look(), both)
  pulls['example/web'][0].isOwn = true
  merge(1)
  assert.deepEqual(await look(), { 'Add a login': ['api #1, web #2', 'Merge web #2 now'] })
  merge(2)
  assert.deepEqual(await look(), { 'Add a login': ['api #1, web #2', 'Merged'] })
})

test('what somebody pushed stays in its change without a pull request, after its workspace is gone', async () => {
  const { root, pulls, session, say, openPull, removeTask, look } = newWork()
  openPull('api', 'login')
  openPull('web', 'login', 'add-a-login')
  const commits = ['api', 'web'].map((name) => ({ repo: name, id: pulls[`example/${name}`][0].head, branch: 'login', base: pulls[`example/${name}`][0].baseHead }))
  // Nobody opened one for web.
  pulls['example/web'] = []
  await say('Add a login', api, web)
  saveRun({ id: 'approves', workspace: root, status: 'approved', createdAt: Date.now(), rounds: [{ number: 1, result: 'approved', commits }] })
  const now = async () => [await look(), ...session.found.changes.map((change) => approvalOf(change)?.text)]
  const all = [{ 'Add a login': ['api #1, web #undefined', 'Open a pull request for web'] }, 'Exactly as it is now.']
  assert.deepEqual(await now(), all)
  removeTask()
  assert.deepEqual(await now(), all)
  const [{ parts }] = session.found.changes
  assert.deepEqual(notesOf(parts[1], parts).map(({ text }) => text), ['Only on origin/add-a-login', 'Waits for api'])
})

for (const withReview of [false, true]) test(`nobody has to look at a branch that an agent left${withReview ? ' between two rounds of a review' : ''} and that is only on the remote`, async () => {
  const { root, pulls, session, say, openPull, removeTask, look } = newWork()
  openPull('api', 'login')
  openPull('web', 'login')
  await say('Add a login', api, web)
  openPull('web', 'again')
  await say(null, web)
  const commitOf = ([first], branch) => ({ repo: first.from.split('/')[1], id: first.head, branch, base: first.baseHead })
  const [[one], [before, after]] = [pulls['example/api'], pulls['example/web']]
  const rounds = [['blocked', before, 'login'], ['approved', after, 'again']].map(([result, its, branch], index) => ({ number: index + 1, result, commits: [commitOf([one], 'login'), commitOf([its], branch)] }))
  if (withReview) saveRun({ id: 'two-rounds', workspace: root, status: 'approved', createdAt: Date.now(), rounds })
  pulls['example/web'] = []
  await look()
  assert.deepEqual(session.found.changes.map((change) => partsOf(change)), [['api login described', 'web again described'], ['web login name']])
  removeTask()
  assert.deepEqual(await look(), { 'Add a login': ['api #1, web #undefined', 'Open a pull request for web'] })
  assert.deepEqual(session.found.changes.map((change) => [partsOf(change), approvalOf(change)?.text]), [[['api login described', 'web again described'], withReview ? 'Exactly as it is now.' : undefined]])
})

test('a review stays with what an agent described in the same task folder, also after somebody deleted that', async () => {
  const { root, pulls, session, say, openPull, removeTask, look } = newWork()
  for (const name of ['api', 'web']) openPull(name, 'login')
  const commits = ['api', 'web'].map((name) => ({ repo: name, id: pulls[`example/${name}`][0].head, branch: 'login', base: pulls[`example/${name}`][0].baseHead }))
  const review = (id, status, result) => saveRun({ id, workspace: root, status, createdAt: Date.now(), rounds: [{ number: 1, result, commits }] })
  const now = async () => {
    await look()
    const [change] = session.found.changes
    const { tone, title } = approvalOf(change) ?? {}
    return [tone, title, nextOf(change).title]
  }
  review('approves', 'approved', 'approved')
  await say('Add a login', api, web)
  const approved = ['success', 'Approved by Codex', 'Merge api #1 first']
  assert.deepEqual(await now(), approved)
  removeTask()
  assert.deepEqual(await now(), approved)
  // The chats of these were in that folder too, so nobody goes on with them.
  for (const [status, result] of [['starting', null], ['running', null], ['running', 'blocked']]) {
    review('approves', status, result)
    assert.deepEqual(await now(), ['neutral', 'The review ended without an approval', 'Merge api #1 first'])
  }
})

test('an agent goes on with the same change on another branch', async () => {
  const { say, openPull, merge, removeTask, look, call } = newWork()
  for (const name of ['api', 'web']) openPull(name, 'login')
  await say('Add a login', api, web)
  openPull('api', 'more')
  await say(null, api)
  // web is still on the first branch, and needs both.
  assert.deepEqual(await look(), { 'Add a login': ['api #1, api #3, web #2', 'Merge api #1 and api #3 first'] })
  openPull('web', 'more')
  await say('Add a login', web)
  const all = 'api #1, api #3, web #2, web #4'
  assert.deepEqual(await look(), { 'Add a login': [all, 'Merge api #1 and api #3 first'] })
  assert.match(await call('related_pull_requests'), /1\. example\/api#1 \(this one\) and example\/api#3\n2\. example\/web#2 and example\/web#4/)
  removeTask()
  assert.deepEqual(await look(), { 'Add a login': [all, 'Merge api #1 and api #3 first'] })
  merge(3)
  assert.deepEqual(await look(), { 'Add a login': [all, 'Merge api #1 and web #4 next'] })
  merge(1, 2, 4)
  assert.deepEqual(await look(), { 'Add a login': [all, 'Merged'] })
})
