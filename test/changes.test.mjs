import assert from 'node:assert/strict'
import test from 'node:test'
import { groupWork, mergedTooSoon, nextInOrder, obstacles, stepsOf, waitsFor } from '../src/changes.mjs'
import { approvalOf } from '../src/view.mjs'
import { pull } from './helpers.mjs'
import { described, original, piece, project, run, TASK, task, withEarlierFile } from './pieces.mjs'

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
  // It can also go on in another workspace. But a branch that somebody made later only has the same name.
  for (const [startedAt, how] of [[null, 'described'], [1, 'described'], [2, 'task']]) {
    const other = groupWork({ pieces: [piece('api', 'login', { place: task('other'), startedAt })], project, descriptions })
    assert.deepEqual(other.changes.map(names), [[`api ${how}`]])
  }
})

test('what somebody named or approved stays in the change, also when nobody finds it', () => {
  const parts = (more) => groupWork({ pieces: [piece('api', 'login')], project, ...more }).changes[0].parts.map(({ repo, isLost, isMissed }) => [repo, isLost, isMissed])
  const login = (name, after = []) => ({ name, branch: 'login', what: '', after })
  const descriptions = [described({ repositories: [login('api', ['web']), login('docs'), login('web')] })]
  // Only api is left, and it waits for web.
  assert.deepEqual(parts({ descriptions }), [['docs', true, false], ['web', true, true], ['api', false, false]])
  assert.deepEqual(parts({ descriptions, gitHubAbout: (repo, branch) => (repo === 'web' && branch === 'login' ? 'asking' : 'known') }), [['docs', true, false], ['web', false, false], ['api', false, false]])
  const commits = ['api', 'web'].map((repo) => ({ repo, id: 'h', branch: 'login', base: 'b' }))
  const runs = [run({ rounds: [{ number: 1, result: 'approved', commits }] })]
  assert.deepEqual(parts({ runs }), [['api', false, false], ['web', true, true]])
  // Somebody said that it isn't part of the change anymore.
  assert.deepEqual(parts({ runs, descriptions: [described({ repositories: [login('api')], without: ['web'] })] }), [['api', false, false]])
})

test('a pull request into another branch is a change of its own', () => {
  const [login, release] = [pull({ number: 1 }), pull({ number: 2, into: 'release' })]
  const pieces = [piece('api', 'develop', { pull: login }), piece('api', 'develop', { id: 'aside', isAside: true, pull: release }), piece('web', 'develop')]
  const { changes } = groupWork({ pieces, project })
  assert.deepEqual(changes.map(({ id, parts }) => [id, ...names({ parts })]), [['branch:develop', 'api name', 'web name'], [`pull:${release.repo}#2`, 'api name']])
})

test('work that is not on a branch of its own is never guessed into a change', () => {
  const pieces = [piece('api', 'main', { place: original }), piece('web', null, { place: original }), piece('docs', 'main', { place: original, isEmpty: true, files: [], commits: [] })]
  const { changes, notOnABranch } = groupWork({ pieces, project })
  assert.deepEqual(changes, [])
  assert.deepEqual(notOnABranch.map(({ repo }) => repo), ['api', 'web'])
})

test('puts together what was reviewed together, whatever the branches are called', () => {
  const commits = [{ repo: 'api', id: 'h', branch: 'login', base: 'b' }, { repo: 'web', id: 'h', branch: 'sign-in', base: 'b' }]
  const pieces = [piece('api', 'login', { place: original }), piece('web', 'sign-in', { place: original })]
  const { changes: [change] } = groupWork({ pieces, project, runs: [run({ rounds: [{ number: 1, result: 'approved', commits }] })] })
  assert.deepEqual([change.title, names(change)], ['Fix the login', ['api run', 'web run']])
  const approval = { state: 'current', commit: 'h', isPartial: false, isUnsure: false, isInPull: true, where: 'here' }
  assert.deepEqual(change.parts.map((part) => part.approval), [approval, approval])
})

const asItWas = { head: 'h', branch: 'main', changes: {} }

test('a review stays with the work that it was about when other branches are on top of that', () => {
  const at = (...ids) => ({ head: ids[0], commits: ids.map((id) => ({ id, title: 'Do it', agents: [] })) })
  const linesOf = (pieces) => groupWork({ pieces, project, runs: [run()] }).changes.map((change) => `${change.parts.map(({ branch }) => branch)}: ${approvalOf(change)?.title ?? 'not reviewed'}`).sort()
  // The branch that was reviewed has another name now, so only the commit can tell.
  const check = (renamed, onTop, expected) => {
    const pieces = [piece('api', 'sign-in', renamed), piece('api', 'more', onTop)]
    for (const all of [pieces, pieces.toReversed()]) assert.deepEqual(linesOf(all), ['more: not reviewed', `sign-in: ${expected}`])
  }
  check(at('h'), at('h2', 'h'), 'Approved by Codex')
  check(at('h2', 'h'), at('h4', 'h3', 'h2', 'h'), 'Changed after the approval')
  // It ends there on GitHub, although there's more here.
  check({ ...at('h3', 'h2', 'h'), pull: pull({ number: 1, head: 'h' }), notInPull: 2, onlyInPull: 0 }, at('h4', 'h'), 'Changed after the approval')
})

test('while a task runs, what changed since it started is a guess', () => {
  const pieces = [
    piece('api', 'login', { place: original }),
    piece('docs', 'main', { place: original, isEmpty: true, files: [], commits: [] }),
    // Nobody could read this one when the task started.
    piece('shared', 'faster', { place: original }),
    piece('web', 'main', { place: original, commits: [], uncommitted: 1 })
  ]
  const running = run({ status: 'running', rounds: [], start: { repos: { api: asItWas, docs: asItWas, shared: null, web: asItWas } } })
  const { changes, looseRuns } = groupWork({ pieces, project, runs: [running] })
  assert.deepEqual(changes.map(({ title, isGuess, parts }) => [title, isGuess, ...names({ parts })]), [['Fix the login', true, 'api since', 'web since'], [null, false, 'shared name']])
  assert.deepEqual(looseRuns, [])
  // Files that were there before it aren't a reason.
  const before = groupWork({ pieces: [{ ...pieces[3], earlier: { [running.id]: [{ path: 'app.js', from: null }] } }], project, runs: [running] })
  assert.deepEqual([before.changes, before.looseRuns.length, before.notOnABranch.length], [[], 1, 1])
  // And once it's over, only the commits of its rounds count.
  const over = groupWork({ pieces, project, runs: [{ ...running, status: 'cancelled' }] })
  assert.deepEqual([over.changes.map(names), over.notOnABranch.map(({ repo }) => repo)], [[['api name'], ['shared name']], ['web']])
})

test('a running task finds what its lead described', () => {
  const pieces = ['api', 'docs', 'web'].map((repo) => piece(repo, repo === 'docs' ? 'typo' : 'login', { place: original }))
  const found = (chats, { names: of = ['api', 'web'], at = 5 } = {}) => {
    const description = described({ updatedAt: 9, chats: chats.map((id) => ({ id, at })), repositories: of.map((name) => ({ name, branch: 'login', what: '', after: [] })) })
    const running = run({ status: 'running', chat: 'mine', createdAt: 3, rounds: [], start: { repos: { api: asItWas, docs: asItWas, web: asItWas } } })
    return groupWork({ pieces, project, descriptions: [description], runs: [running] }).changes.map((change) => [change.title, Boolean(change.run), ...names(change)])
  }
  const together = [['Rename the seller', true, 'api described', 'docs since', 'web described']]
  assert.deepEqual(found(['other', 'mine']), together)
  // Not every agent knows its own chat. Then it takes most of what changed.
  assert.deepEqual(found([]), together)
  assert.deepEqual(found([], { names: ['api'] }), [['Rename the seller', false, 'api described'], ['Fix the login', true, 'docs since', 'web since']])
  // Somebody else described these, or the same chat did before it started on this task. Others can still change them later.
  const apart = [['Rename the seller', false, 'api described', 'web described'], ['Fix the login', true, 'docs since']]
  assert.deepEqual(found(['other']), apart)
  assert.deepEqual(found(['mine'], { at: 2 }), apart)
})

test('a running task is about everything that its lead described since it started, and most of all about the last one', () => {
  const said = (id, title, at, repo) => described({ id, title, updatedAt: 10 - at, chats: [{ id: 'mine', at }], repositories: [{ name: repo, branch: 'login', what: '', after: [] }] })
  const running = run({ status: 'running', chat: 'mine', createdAt: 3, rounds: [], start: { repos: { api: asItWas, docs: asItWas, web: asItWas } } })
  const descriptions = [said('a', 'Before', 2, 'shared'), said('b', 'First', 4, 'api'), said('c', 'Then', 6, 'web')]
  const { changes } = groupWork({ pieces: ['api', 'docs', 'shared', 'web'].map((repo) => piece(repo, 'login', { place: original })), project, descriptions, runs: [running] })
  assert.deepEqual(changes.map((change) => [change.title, Boolean(change.run), ...names(change)]), [['Before', false, 'shared described'], ['First', true, 'api described'], ['Then', true, 'docs since', 'web described']])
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
  // The reviewers knew that somebody else had this one there before, so it's no reason to doubt.
  assert.deepEqual(approval({ uncommitted: 1, ...withEarlierFile('login-1a2b') }), { api: 'current', web: 'outside' })
  assert.deepEqual(approval({ uncommitted: 1, ...withEarlierFile('another-3c4d') }), { api: 'changed', web: 'outside' })
  // Somebody pushed from another computer.
  assert.deepEqual(approval({ pull: pull({ head: 'pushed later' }) }), { api: 'changed', web: 'outside' })
  assert.deepEqual(approval({ pull: pull({ head: 'pushed later' }), notInPull: 1, onlyInPull: 1 }), { api: 'changed', web: 'outside' })
  // The other way around, it's only not there yet.
  assert.deepEqual(approval({ pull: pull({ head: 'pushed before' }), notInPull: 1, onlyInPull: 0 }), { api: 'current', web: 'outside' })
  // A blocked round about both, and then an approved one about only one of them.
  const both = [{ repo: 'api', id: 'old', branch: 'login' }, { repo: 'web', id: 'h', branch: 'login' }]
  assert.deepEqual(approval({}, [{ number: 1, result: 'blocked', commits: both }, { number: 2, result: 'approved', commits: [both[0]].map((item) => ({ ...item, id: 'h' })) }]), { api: 'current', web: 'outside' })
})

test('an approval was also for what nobody sees in the change anymore', () => {
  const commits = ['api', 'web'].map((repo) => ({ repo, id: 'h', branch: 'login', base: 'b' }))
  const textWith = (api, more) => {
    const descriptions = [described({ repositories: [{ name: 'web', branch: 'login', what: '', after: [] }], ...more })]
    const { changes: [change] } = groupWork({ pieces: [piece('api', 'login', api), piece('web', 'login')], project, descriptions, runs: [run({ rounds: [{ number: 1, result: 'approved', commits }] })] })
    return [change.parts.map(({ repo }) => repo).join(', '), approvalOf(change).text]
  }
  // Somebody threw its work away. That's a question, unless an agent said that it isn't part of this.
  const thrownAway = { head: 'b', commits: [], files: [], isEmpty: true }
  assert.deepEqual(textWith(thrownAway), ['api, web', 'Codex approved an older version of api.'])
  assert.deepEqual(textWith(thrownAway, { without: ['api'] }), ['web', "It was also for api, which isn't here anymore."])
  assert.deepEqual(textWith({}, { without: ['api'] }), ['api, web', 'Exactly as it is now.'])
})

test("an approval says when there's earlier work that nobody looked at, however long the branch is", () => {
  const isPartial = (more) => groupWork({ pieces: [piece('api', 'login', { place: original, ...more })], project, runs: [run()] }).changes[0].parts[0].approval.isPartial
  const [newest] = piece('api').commits
  assert.equal(isPartial({}), false)
  // The reviewers compared it with b, and it starts before that one.
  assert.equal(isPartial({ base: 'a', commits: [newest, { ...newest, id: 'b' }] }), true)
  assert.equal(isPartial({ base: 'a', otherCommits: ['b'] }), true)
  // They looked at more than there is, because some of it is in main by now.
  assert.equal(isPartial({ base: 'c', otherCommits: ['d'] }), false)
})

test('files from before a task stay loose, and keep nothing from being finished', () => {
  const merged = { pull: pull({ state: 'merged', head: 'h' }), notInPull: 0 }
  const pieces = [piece('api', 'login', { place: original, uncommitted: 1, ...merged, ...withEarlierFile('login-1a2b') })]
  const { changes: [change], notOnABranch } = groupWork({ pieces, project, runs: [run()] })
  assert.deepEqual([change.isFinished, change.parts[0].uncommitted, change.parts[0].files.map(({ path }) => path)], [true, 0, ['app.js']])
  assert.deepEqual(notOnABranch.map(({ repo, branch, uncommitted, commits, files }) => [repo, branch, uncommitted, commits.length, files.map(({ path }) => path)]), [['api', 'login', 1, 0, ['notes.txt']]])
  // Another workspace can stand for this one. That one doesn't have the file.
  const copy = piece('api', 'look', { ...merged, place: original })
  const both = groupWork({ pieces: [copy, piece('api', 'login', { ...merged, ...withEarlierFile('login-1a2b'), place: task(), uncommitted: 1 })], project, runs: [run()] })
  assert.deepEqual([both.changes.map((item) => item.parts.map(({ branch }) => branch)), both.notOnABranch.map(({ branch, files }) => [branch, files.map(({ path }) => path)])], [[['look']], [['login', ['notes.txt']]]])
  // Without the task, nobody knows better than that the file belongs to this branch.
  const alone = groupWork({ pieces, project })
  assert.deepEqual([alone.changes[0].isFinished, alone.changes[0].parts[0].uncommitted, alone.notOnABranch], [false, 1, []])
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

const parts = (...list) => list.map(([repo, after = [], more = {}]) => ({ id: repo, repo, after, before: [], isMerged: false, isClosed: false, github: 'known', ...more }))

test('counts who goes first', () => {
  const steps = (list) => Object.fromEntries(stepsOf(list))
  assert.deepEqual(steps(parts(['web', ['api']], ['docs', ['web', 'api']], ['api', ['shared']], ['shared'])), { shared: 1, api: 2, web: 3, docs: 4 })
  assert.deepEqual(steps(parts(['web', ['api']], ['docs', ['api']], ['api'])), { api: 1, web: 2, docs: 2 })
})

test('an order goes on through another change', () => {
  /** The order was shop, api, web, docs. Then somebody described api apart from that, and it can wait for something new. */
  const changesWith = (states = {}, { needsCore = false } = {}) => {
    const pieces = ['shop', 'api', 'web', 'docs', 'core'].map((repo, index) => piece(repo, 'login', { pull: pull({ number: index + 1, state: states[repo] ?? 'open' }), notInPull: 0, onlyInPull: 0 }))
    const say = (id, updatedAt, order) => described({ id, title: id, updatedAt, repositories: Object.entries(order).map(([name, after]) => ({ name, branch: 'login', what: '', after })) })
    const descriptions = [say('Release', 1, { shop: [], api: ['shop'], web: ['api'], docs: ['web'] }), say('Billing', 2, { api: needsCore ? ['core'] : [], ...(needsCore && { core: [] }) }), say('Core', 3, { core: [] })]
    return groupWork({ pieces, project, descriptions }).changes
  }
  const orderIn = (changes, title) => {
    const { parts } = changes.find((change) => change.title === title)
    return parts.map(({ step, repo, after, before }) => `${step}. ${repo} after ${[...parts.filter(({ id }) => after.includes(id)), ...before].map((part) => part.repo).join(', ') || 'nothing'}`)
  }
  assert.deepEqual(orderIn(changesWith(), 'Release'), ['1. shop after nothing', '2. web after shop, api', '3. docs after web'])
  assert.deepEqual(orderIn(changesWith(), 'Billing'), ['1. api after shop'])
  // Somebody merged it too soon. What needs it needs the rest all the same.
  const early = changesWith({ api: 'merged' })
  assert.deepEqual(orderIn(early, 'Release'), ['1. shop after nothing', '2. web after shop', '3. docs after web'])
  assert.deepEqual(early.map((change) => [change.title, change.isFinished, mergedTooSoon(change).length]), [['Core', false, 0], ['Billing', false, 1], ['Release', false, 0]])
  assert.deepEqual(orderIn(changesWith({ shop: 'merged', api: 'merged' }, { needsCore: true }), 'Release'), ['1. shop after nothing', '2. web after shop, core', '3. docs after web'])
  assert.deepEqual(orderIn(changesWith({ shop: 'merged', api: 'merged', core: 'merged' }, { needsCore: true }), 'Release'), ['1. shop after nothing', '2. web after shop', '3. docs after web'])
})

test('knows whose turn it is, and what was merged too soon', () => {
  const list = parts(['shared', [], { isMerged: true }], ['api', ['shared']], ['web', ['api']])
  assert.deepEqual(nextInOrder({ parts: list, hasOrder: true }).map(({ repo }) => repo), ['api'])
  assert.deepEqual(waitsFor(list[2], list).map(({ repo }) => repo), ['api'])
  assert.deepEqual(mergedTooSoon({ parts: list }), [])
  const wrong = parts(['shared'], ['api', ['shared'], { isMerged: true }])
  assert.deepEqual(mergedTooSoon({ parts: wrong }).map(({ repo }) => repo), ['api'])
})

test('says what keeps a pull request from being merged', () => {
  const part = (more, pullMore) => ({ uncommitted: 0, github: 'known', notInPull: 0, onlyInPull: 0, isIntoHere: true, moreIn: [], pull: pullMore === null ? null : pull(pullMore), ...more })
  assert.deepEqual(obstacles(part({})), [])
  assert.deepEqual(obstacles(part({}, null)), ['no-pull'])
  assert.deepEqual(obstacles(part({ github: 'unknown' }, null)), ['no-answer'])
  assert.deepEqual(obstacles(part({ github: 'elsewhere', uncommitted: 1 }, null)), ['uncommitted', 'not-on-github'])
  assert.deepEqual(obstacles(part({ uncommitted: 2, notInPull: 1 })), ['uncommitted', 'not-pushed'])
  assert.deepEqual(obstacles(part({}, { state: 'draft', review: 'required', checks: { state: 'running', failed: [] } })), ['checks-running', 'needs-review', 'draft'])
  assert.deepEqual(obstacles(part({}, { canMerge: 'no' })), ['blocked'])
  // What nobody knows is never a green light.
  assert.deepEqual(obstacles(part({}, { canMerge: 'unknown' })), ['unknown'])
  assert.deepEqual(obstacles(part({}, { checks: { state: 'waiting', failed: [] } })), ['unknown'])
  assert.deepEqual(obstacles(part({ notInPull: null, onlyInPull: null })), ['not-here'])
  assert.deepEqual(obstacles(part({ isIntoHere: false })), ['into-not-here'])
  assert.deepEqual(obstacles(part({ isIntoHere: false, isMixed: true })), ['mixed'])
  assert.deepEqual(obstacles(part({ moreIn: ['mine'] })), ['more-here'])
  // A repository without checks has nothing to wait for.
  assert.deepEqual(obstacles(part({}, { checks: { state: 'none', failed: [] } })), [])
  // What a task did on main only has to be pushed.
  const onMain = { task: 'login-1a2b', commits: [{}] }
  assert.deepEqual(obstacles(part({ ...onMain, notPushed: 1 }, null)), ['only-here'])
  assert.deepEqual(obstacles(part({ ...onMain, notPushed: null }, null)), ['only-here'])
  assert.deepEqual(obstacles(part({ ...onMain, notPushed: 0, uncommitted: 1 }, null)), ['uncommitted'])
  assert.deepEqual(obstacles(part({ ...onMain, notPushed: null, github: 'local' }, null)), ['no-remote'])
})
