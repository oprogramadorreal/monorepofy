// Every state that a repository can be in, together with every other one. Whatever comes together, the
// panel has to say whole sentences, and nothing may look finished, approved or ready when it isn't.
import assert from 'node:assert/strict'
import test from 'node:test'
import { groupWork } from '../src/changes.mjs'
import { approvalOf, nextOf, notesOf } from '../src/view.mjs'
import { pull } from './helpers.mjs'
import { described, original, piece, project, run } from './pieces.mjs'

const pushed = (about, more = {}) => ({ pull: pull({ head: 'h', ...about }), notInPull: 0, onlyInPull: 0, ...more })
const checks = (state, failed = []) => pushed({ checks: { state, failed } })
const later = { head: 'newer' }
/** One that goes into the branch of another one, see `onwardFrom`. */
const into = (state, its = null) => ({ into: 'topic', onward: { name: 'topic', goal: 'main', pull: its && pull({ number: 2, branch: 'topic', state: its }), state } })

const nothing = { isEmpty: true, commits: [], files: [] }
const away = { ...nothing, isAway: true, head: null }

/**
 * Only `ready` can be merged, and what's `approved` is exactly the commit that the reviewers looked at. It's
 * `unsure` when it can be in already, as far as anybody can tell from here, and `gone` when nobody finds it. With
 * `isIntoAnother`, it goes somewhere else than work usually does, so nothing about it is green.
 */
const STATES = {
  'not started': { ...nothing, isApproved: true },
  'merged by hand': { ...nothing, hasLanded: true, isDone: true, isApproved: true },
  'thrown away': { ...away, isGone: true },
  'thrown away, while asking GitHub': { ...away, github: 'asking', isUnsure: true },
  ready: { ...pushed(), isReady: true, isApproved: true },
  'without checks': { ...checks('none'), isReady: true, isApproved: true },
  'approved on GitHub': { ...pushed({ review: 'approved' }), isReady: true, isApproved: true },
  merged: { ...pushed({ state: 'merged' }), isDone: true, isApproved: true },
  'merged, with an old answer': { ...pushed({ state: 'merged', isOld: true }), isDone: true, isApproved: true },
  'merged, and then more': pushed({ state: 'merged' }, { ...later, notInPull: 1, isUnsure: true }),
  'merged into an open one': { ...pushed({ state: 'merged', ...into('open', 'open') }), isApproved: true, isIntoAnother: true },
  'merged into one that was merged before': { ...pushed({ state: 'merged', ...into('over', 'merged') }), isApproved: true, isIntoAnother: true },
  'merged into a branch that nobody knows': { ...pushed({ state: 'merged', ...into('unknown') }), isDone: true, isApproved: true, isIntoAnother: true },
  'into an open one': { ...pushed(into('open', 'draft')), isApproved: true, isIntoAnother: true },
  'into a closed one': { ...pushed(into('over', 'closed')), isApproved: true, isIntoAnother: true },
  'into a branch that nobody knows': { ...pushed(into('unknown')), isApproved: true, isIntoAnother: true },
  closed: { ...pushed({ state: 'closed' }), isClosed: true, isApproved: true },
  'closed, and then more': pushed({ state: 'closed' }, { ...later, notInPull: 1 }),
  draft: { ...pushed({ state: 'draft' }), isApproved: true },
  conflicts: { ...pushed({ hasConflicts: true, canMerge: 'no' }), isApproved: true },
  'failed checks': { ...checks('failed', [{ name: 'test' }]), isApproved: true },
  'failed checks without a name': { ...checks('failed'), isApproved: true },
  'running checks': { ...checks('running'), isApproved: true },
  'checks that nobody can see': { ...checks('unknown'), isApproved: true },
  'checks that start soon': { ...checks('waiting'), isApproved: true },
  'changes requested': { ...pushed({ review: 'changes' }), isApproved: true },
  'needs a review': { ...pushed({ review: 'required', canMerge: 'no' }), isApproved: true },
  behind: { ...pushed({ canMerge: 'behind' }), isApproved: true },
  blocked: { ...pushed({ canMerge: 'no' }), isApproved: true },
  'GitHub is still thinking': { ...pushed({ canMerge: 'unknown' }), isApproved: true },
  'an old answer': pushed({ isOld: true }, { isUnsure: true }),
  'not pushed': pushed({ head: 'older' }, { notInPull: 1 }),
  'more on GitHub': pushed({ head: 'newer' }, { onlyInPull: 1 }),
  'something unknown on GitHub': pushed({ head: 'newer' }, { notInPull: null, onlyInPull: null }),
  "into a branch that isn't here": pushed({ into: 'release' }, { isIntoHere: false }),
  'merged with the other branch in both directions': pushed({}, { isIntoHere: false, isMixed: true }),
  'not committed': pushed({}, { uncommitted: 1 }),
  'more commits': pushed({}, { ...later, notInPull: 1 }),
  'more commits, and pushed': { ...pushed({ head: 'newer' }, later), isReady: true },
  'in the middle of a merge': { ...pushed({}, { busy: 'merge', conflicts: 1, uncommitted: 1 }) },
  'without a pull request': { isApproved: true },
  'without a remote': { github: 'local', isApproved: true },
  'on another server': { github: 'elsewhere', isApproved: true, isUnsure: true },
  'asking GitHub': { github: 'asking', isApproved: true, isUnsure: true },
  'no word from GitHub': { github: 'unknown', isApproved: true, isUnsure: true }
}
const names = Object.keys(STATES)
/** Enough of them for three at a time. */
const SOME = ['ready', 'merged', 'merged into an open one', 'merged into a branch that nobody knows', 'closed', 'not started', 'merged by hand', 'thrown away', 'failed checks', 'an old answer', 'not pushed', 'without a pull request', 'on another server']

/** What waits for what. */
const ORDERS = { none: {}, one: { web: ['api'] }, chain: { web: ['api'], docs: ['web'] }, fork: { web: ['api'], docs: ['api'] }, join: { docs: ['api', 'web'] } }

function check(states, orderName, { isReviewed = true } = {}) {
  const order = ORDERS[orderName]
  const every = Object.entries(states)
  const pieces = every.map(([repo, state]) => piece(repo, 'login', { place: STATES[state].isAway ? null : original, ...STATES[state] }))
  const repositories = every.map(([name]) => ({ name, branch: 'login', what: '', after: order[name] ?? [] }))
  const approved = run({ rounds: [{ number: 1, result: 'approved', commits: every.map(([repo]) => ({ repo, id: 'h', branch: 'login', base: 'b' })) }] })
  const { changes: [change] } = groupWork({ pieces, project, runs: isReviewed ? [approved] : [], descriptions: [described({ repositories })] })
  // Without anything left of it, it's no change anymore.
  assert.equal(Boolean(change), every.some(([, state]) => !STATES[state].isGone), JSON.stringify(states))
  if (!change) return
  const [next, approval] = [nextOf(change), approvalOf(change) ?? { title: 'No review', text: '' }]
  const about = `${every.map(([repo, state]) => `${repo}: ${state}`).join(', ')}, order: ${orderName}\n${next.title} | ${next.text}\n${approval.title} | ${approval.text}`

  for (const { text } of [next, { text: next.title }, approval, { text: approval.title }, ...change.parts.flatMap((part) => notesOf(part, change.parts))]) {
    assert.doesNotMatch(text, /undefined|null|NaN|\[object|\s\s|^\s|\s$|\s[.,]/, about)
  }
  assert.ok(next.title && approval.title, about)

  const stateOf = (repo) => STATES[states[repo]]
  const isIts = (repo) => (order[repo] ?? []).every((other) => !states[other] || stateOf(other).isDone)
  const all = (is) => every.every(([repo]) => is(stateOf(repo)))
  const isOver = ({ isDone, isClosed, isGone }) => isDone || isClosed || isGone
  // Somebody approved it, or the rest can need it. Without an order, nobody knows.
  const isNeeded = (repo) => !all(isOver) && (orderName === 'none' || every.some(([other]) => order[other]?.includes(repo)))
  const isMissed = every.some(([repo]) => stateOf(repo).isGone && (isReviewed || isNeeded(repo)))
  assert.equal(change.isFinished, all(isOver) && !isMissed, about)
  if (next.tone === 'success') assert.ok(!isMissed && !every.some(([repo]) => stateOf(repo).isIntoAnother && (stateOf(repo).isDone || isIts(repo))), about)
  if (next.tone === 'success' && !all(({ isDone }) => isDone)) {
    const ready = every.map(([repo]) => repo).filter((repo) => next.title.includes(`${repo} #1`))
    assert.ok(ready.length, about)
    for (const repo of ready) assert.ok(stateOf(repo).isReady && isIts(repo), about)
  }
  // Green is only for what nobody has a doubt about. But no false alarm either.
  if (all(({ isReady }) => isReady)) assert.equal(next.tone, isReviewed && !all(({ isApproved }) => isApproved) ? 'neutral' : 'success', about)
  if (next.tone === 'success' && !change.isFinished) assert.ok(!isReviewed || approval.tone === 'success', about)
  const isOut = (repo) => states[repo] && ['isDone', 'isGone', 'isUnsure'].every((name) => !stateOf(repo)[name])
  const isEarly = every.some(([repo]) => stateOf(repo).isDone && (order[repo] ?? []).some(isOut))
  assert.equal(next.title.includes('too soon'), isEarly && !change.isFinished, about)
  assert.equal(approval.tone === 'success', isReviewed && all(({ isApproved }) => isApproved), about)
}

/** Whether somebody changed it since the review, or it's gone. */
const isStale = ({ head = 'h', uncommitted = 0, pull: its }) => head !== 'h' || uncommitted > 0 || its?.head === 'newer'

/** The same when a newer description has one of two, and web waits for api. The same reviewers looked at both. */
function checkApart(states, taken, { isReviewed = true } = {}) {
  const every = Object.entries(states)
  const pieces = every.map(([repo, state]) => piece(repo, 'login', { place: STATES[state].isAway ? null : original, ...STATES[state] }))
  const [older, newer] = [{ api: [], web: ['api'] }, { [taken]: [] }].map((order, index) => described({ id: ['older', 'newer'][index], title: ['Older', 'Newer'][index], updatedAt: index, repositories: Object.entries(order).map(([name, after]) => ({ name, branch: 'login', what: '', after })) }))
  const approved = run({ rounds: [{ number: 1, result: 'approved', commits: every.map(([repo]) => ({ repo, id: 'h', branch: 'login', base: 'b' })) }] })
  const { changes } = groupWork({ pieces, project, runs: isReviewed ? [approved] : [], descriptions: [older, newer] })
  const stateOf = (repo) => STATES[states[repo]]
  for (const change of changes) {
    const [next, approval] = [nextOf(change), approvalOf(change)]
    const about = `${every.map(([repo, state]) => `${repo}: ${state}`).join(', ')}, ${taken} is in a newer one\n${change.title}: ${next.title} | ${next.text}\n${approval?.title} | ${approval?.text}`
    for (const { text } of [next, { text: next.title }, ...(approval ? [approval, { text: approval.title }] : []), ...change.parts.flatMap((part) => notesOf(part, change.parts))]) assert.doesNotMatch(text, /undefined|null|NaN|\[object|\s\s|^\s|\s$|\s[.,]/, about)
    const [{ repo }] = change.parts.filter(({ isLost }) => !isLost)
    const isIts = repo === 'api' || (stateOf('api').isDone && !stateOf('api').isIntoAnother)
    // What the reviewers said is with all of it, and it's only worth as much as what's left of both.
    const other = repo === 'api' ? 'web' : 'api'
    const isExact = Boolean(stateOf(repo).isApproved) && !isStale(stateOf(other))
    assert.deepEqual([Boolean(approval), approval?.tone === 'success'], [isReviewed, isReviewed && isExact], about)
    // Green is only for what's ready and doesn't wait for anything, and then it's always green.
    if (!change.isFinished) assert.equal(next.tone === 'success', Boolean(stateOf(repo).isReady && isIts && (!isReviewed || isExact)), about)
    assert.equal(next.title.includes('too soon'), repo === 'web' && Boolean(stateOf('web').isDone) && !['isDone', 'isGone', 'isUnsure', 'isClosed'].some((name) => stateOf('api')[name]), about)
  }
}

/** Three in a row, and a newer description has the one in the middle. The last one waits for both of them. */
function checkThrough(states) {
  const [first, middle, last] = ['api', 'web', 'docs']
  const pieces = Object.entries(states).map(([repo, state]) => piece(repo, 'login', { place: STATES[state].isAway ? null : original, ...STATES[state] }))
  const say = (id, updatedAt, order) => described({ id, title: id, updatedAt, repositories: Object.entries(order).map(([name, after]) => ({ name, branch: 'login', what: '', after })) })
  const { changes } = groupWork({ pieces, project, descriptions: [say('Older', 1, { [first]: [], [middle]: [first], [last]: [middle] }), say('Newer', 2, { [middle]: [] })] })
  const isIn = (repo) => Boolean(STATES[states[repo]].isDone && !STATES[states[repo]].isIntoAnother)
  const goesFirst = { [first]: [], [middle]: [first], [last]: [first, middle] }
  for (const change of changes) {
    const next = nextOf(change)
    const about = `${Object.entries(states).map(([repo, state]) => `${repo}: ${state}`).join(', ')}\n${change.title}: ${next.title} | ${next.text}`
    if (next.tone !== 'success' || change.isFinished) continue
    const ready = Object.keys(states).filter((repo) => next.title.includes(`${repo} #1`))
    assert.ok(ready.length, about)
    for (const repo of ready) assert.ok(goesFirst[repo].every(isIn), about)
  }
}

test('nothing looks finished, approved or ready when it is not, whatever comes together', () => {
  for (const how of [{ isReviewed: true }, { isReviewed: false }]) {
    for (const api of names) {
      check({ api }, 'none', how)
      for (const web of names) for (const order of ['none', 'one']) check({ api, web }, order, how)
      for (const web of names) for (const taken of ['api', 'web']) checkApart({ api, web }, taken, how)
    }
    for (const api of SOME) for (const web of SOME) for (const docs of SOME) for (const order of Object.keys(ORDERS)) check({ api, web, docs }, order, how)
  }
  for (const api of names) for (const web of names) for (const docs of SOME) checkThrough({ api, web, docs })
})
