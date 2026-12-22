import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'
import { groupWork, mergedTooSoon, nextInOrder, obstacles, stepsOf, waitsFor } from '../src/changes.mjs'
import { pull } from './helpers.mjs'

const SHOP = join('/code', 'shop')
const project = { folder: SHOP, here: SHOP }
const TASK = join('/tasks', 'login')
const task = (id = 'login') => ({ kind: 'task', id: `task:${id}`, root: join('/tasks', id), name: id })
const original = { kind: 'original', id: 'original', root: null, name: null }

/** A piece of work with one changed file, unless it says something else. */
function piece(repo, branch, more = {}) {
  const place = more.place ?? null
  return {
    id: [repo, branch ?? '', place?.id ?? ''].join('\n'), repo, about: null, branch, place, folder: join(place?.root ?? SHOP, repo), isCheckedOut: Boolean(place), isLoose: !branch || branch === 'main',
    isAway: false, slug: `example/${repo}`, pull: null, busy: null, into: 'main', uncommitted: 0, conflicts: 0, fromBefore: [], github: 'known', pushed: null, base: 'b', head: 'h',
    commits: [{ id: 'h', title: 'Do it', agents: [] }], files: [{ path: 'app.js' }], isEmpty: false, changedAt: 1, problem: null, notPushed: null, notHere: 0, notInPull: null, onlyInPull: null, ...more
  }
}
const described = (more) => ({ id: 'rename-1a2b', project: SHOP, task: null, title: 'Rename the seller', why: '', by: 'Claude', createdAt: 1, updatedAt: 1, repositories: [], ...more })
const names = (change) => change.parts.map(({ repo, how }) => `${repo} ${how}`)

test('what an agent said is stronger than the task, and the task is stronger than a name', () => {
  const pieces = [piece('api', 'login', { place: task() }), piece('web', 'login', { place: task() }), piece('docs', 'login'), piece('shared', 'login')]
  const { changes } = groupWork({ pieces, project, descriptions: [described({ task: 'task:login', repositories: [{ name: 'api', branch: 'login', what: 'Adds it', after: [] }] })] })
  assert.deepEqual(changes.map(names), [['api described', 'web task'], ['docs name', 'shared name']])
  assert.deepEqual(changes.map(({ isGuess }) => isGuess), [false, true])
  assert.equal(changes[0].title, 'Rename the seller')
  assert.equal(changes[0].parts[0].what, 'Adds it')
})

test('two tasks with the same branch name stay apart', () => {
  const pieces = [piece('api', 'fix', { place: task('one') }), piece('web', 'fix', { place: task('two') }), piece('docs', 'fix')]
  const { changes } = groupWork({ pieces, project })
  assert.deepEqual(changes.map(names), [['api task'], ['web task'], ['docs name']])
})

test('a description finds its work after somebody renamed the branch or deleted the task folder', () => {
  const descriptions = [described({ task: 'task:login', repositories: [{ name: 'api', branch: 'login', what: '', after: [] }] })]
  const renamed = groupWork({ pieces: [piece('api', 'better-login', { place: task() })], project, descriptions })
  assert.deepEqual(renamed.changes.map(names), [['api described']])
  const gone = groupWork({ pieces: [piece('api', 'login', { isAway: true, pull: pull() })], project, descriptions })
  assert.deepEqual(gone.changes.map(names), [['api described']])
  // Another task that happens to use the same name isn't it.
  const other = groupWork({ pieces: [piece('api', 'login', { place: task('other') })], project, descriptions })
  assert.deepEqual(other.changes.map(names), [['api task']])
})

test('work that is not on a branch of its own is never guessed into a change', () => {
  const pieces = [piece('api', 'main', { place: original }), piece('web', null, { place: original }), piece('docs', 'main', { place: original, isEmpty: true, files: [], commits: [] })]
  const { changes, notOnABranch } = groupWork({ pieces, project })
  assert.deepEqual(changes, [])
  assert.deepEqual(notOnABranch.map(({ repo }) => repo), ['api', 'web'])
})

const run = (more) => ({
  id: 'login-1a2b', title: 'Fix the login', folder: SHOP, status: 'approved', createdAt: 1, lead: 'Claude', reviewers: ['Codex'], maxRounds: 3, start: null,
  rounds: [{ number: 1, result: 'approved', commits: [{ repo: 'api', id: 'h', branch: 'login', base: 'b' }] }], ...more
})

test('puts together what was reviewed together, whatever the branches are called', () => {
  const commits = [{ repo: 'api', id: 'h', branch: 'login', base: 'b' }, { repo: 'web', id: 'h', branch: 'sign-in', base: 'b' }]
  const pieces = [piece('api', 'login', { place: original }), piece('web', 'sign-in', { place: original })]
  const { changes: [change] } = groupWork({ pieces, project, runs: [run({ rounds: [{ number: 1, result: 'approved', commits }] })] })
  assert.deepEqual([change.title, names(change)], ['Fix the login', ['api run', 'web run']])
  assert.deepEqual(change.parts.map(({ approval }) => approval), [{ state: 'current', commit: 'h' }, { state: 'current', commit: 'h' }])
})

test('an approval is only for the commits of the round that got it', () => {
  const approval = (more, rounds) => {
    const pieces = [piece('api', 'login', { place: original, ...more }), piece('web', 'login', { place: original })]
    const { changes } = groupWork({ pieces, project, runs: [run(rounds && { rounds })] })
    return Object.fromEntries(changes.flatMap(({ parts }) => parts).map(({ repo, approval: { state } }) => [repo, state]))
  }
  assert.deepEqual(approval({}), { api: 'current', web: 'outside' })
  assert.deepEqual(approval({ head: 'newer' }), { api: 'changed', web: 'outside' })
  assert.deepEqual(approval({ uncommitted: 1 }), { api: 'changed', web: 'outside' })
  // The reviewers knew about these, so they're no reason to doubt.
  assert.deepEqual(approval({ uncommitted: 1, fromBefore: ['notes.txt'] }), { api: 'current', web: 'outside' })
  // Somebody pushed from another computer.
  assert.deepEqual(approval({ pull: pull({ head: 'pushed later' }) }), { api: 'changed', web: 'outside' })
  // A blocked round about both, and then an approved one about only one of them.
  const both = [{ repo: 'api', id: 'old', branch: 'login' }, { repo: 'web', id: 'h', branch: 'login' }]
  assert.deepEqual(approval({}, [{ number: 1, result: 'blocked', commits: both }, { number: 2, result: 'approved', commits: [both[0]].map((item) => ({ ...item, id: 'h' })) }]), { api: 'current', web: 'outside' })
})

test('a run without an approval says so, and one without work is kept for the list', () => {
  const pieces = [piece('api', 'login', { place: original })]
  const { changes: [change] } = groupWork({ pieces, project, runs: [run({ status: 'running', rounds: [{ number: 1, result: 'blocked', commits: [{ repo: 'api', id: 'h', branch: 'login' }] }] })] })
  assert.deepEqual([change.isApproved, change.parts[0].approval], [false, null])
  const { looseRuns, changes } = groupWork({ pieces, project, runs: [run({ status: 'running', rounds: [] })] })
  assert.deepEqual([looseRuns.length, changes.length, changes[0].run], [1, 1, null])
})

test('a run in a task folder belongs to that task, even before the first round', () => {
  const pieces = [piece('api', 'login', { place: task() })]
  const { changes: [change] } = groupWork({ pieces, project, runs: [run({ folder: TASK, status: 'running', rounds: [] })] })
  assert.deepEqual([change.id, change.run?.id], ['task:login', 'login-1a2b'])
})

const parts = (...list) => list.map(([repo, after = [], more = {}]) => ({ repo, after, isMerged: false, isClosed: false, ...more }))

test('counts who goes first', () => {
  const steps = (list) => Object.fromEntries(stepsOf(list))
  assert.deepEqual(steps(parts(['web', ['api']], ['docs', ['web', 'api']], ['api', ['shared']], ['shared'])), { shared: 1, api: 2, web: 3, docs: 4 })
  assert.deepEqual(steps(parts(['web', ['api']], ['docs', ['api']], ['api'])), { api: 1, web: 2, docs: 2 })
  // A circle can only come from a file that somebody wrote by hand. It must not hang.
  assert.equal(stepsOf(parts(['a', ['b']], ['b', ['a']])).size, 2)
})

test('knows whose turn it is, and what was merged too soon', () => {
  const list = parts(['shared', [], { isMerged: true }], ['api', ['shared']], ['web', ['api']])
  assert.deepEqual(nextInOrder({ parts: list, hasOrder: true }).map(({ repo }) => repo), ['api'])
  assert.deepEqual(waitsFor(list[2], list), ['api'])
  assert.deepEqual(mergedTooSoon({ parts: list }), [])
  const wrong = parts(['shared'], ['api', ['shared'], { isMerged: true }])
  assert.deepEqual(mergedTooSoon({ parts: wrong }).map(({ repo }) => repo), ['api'])
})

test('says what keeps a pull request from being merged', () => {
  const part = (more, pullMore) => ({ uncommitted: 0, fromBefore: [], github: 'known', notInPull: 0, onlyInPull: 0, pull: pullMore === null ? null : pull(pullMore), ...more })
  assert.deepEqual(obstacles(part({})), [])
  assert.deepEqual(obstacles(part({}, null)), ['no-pull'])
  assert.deepEqual(obstacles(part({ github: 'unknown' }, null)), ['no-answer'])
  assert.deepEqual(obstacles(part({ github: 'elsewhere', uncommitted: 1 }, null)), ['uncommitted', 'not-on-github'])
  assert.deepEqual(obstacles(part({ uncommitted: 1, fromBefore: ['notes.txt'] })), [])
  assert.deepEqual(obstacles(part({ uncommitted: 2, notInPull: 1 })), ['uncommitted', 'not-pushed'])
  assert.deepEqual(obstacles(part({}, { state: 'draft', review: 'required', checks: { state: 'running', failed: [] } })), ['checks-running', 'needs-review', 'draft'])
  assert.deepEqual(obstacles(part({}, { canMerge: 'no' })), ['blocked'])
  // What nobody knows is never a green light.
  assert.deepEqual(obstacles(part({}, { canMerge: 'unknown' })), ['unknown'])
  assert.deepEqual(obstacles(part({ notInPull: null, onlyInPull: null })), ['not-here'])
  // A repository without checks has nothing to wait for.
  assert.deepEqual(obstacles(part({}, { checks: { state: 'none', failed: [] } })), [])
})
