// What somebody said about the order still counts when a newer description has one of the repositories.
import assert from 'node:assert/strict'
import test from 'node:test'
import { groupWork } from '../src/changes.mjs'
import { nextOf, notesOf } from '../src/view.mjs'
import { pull } from './helpers.mjs'
import { described, original, piece, project } from './pieces.mjs'

const NUMBERS = { api: 1, docs: 2, shared: 3, web: 4 }
const NO_PULL = { place: original }
const open = (repo, more = {}) => ({ pull: pull({ number: NUMBERS[repo], ...more }), notInPull: 0, onlyInPull: 0, place: original })
const merged = (repo) => open(repo, { state: 'merged' })

/**
 * What each change says, by its title. The newest description comes first, as `[title, { api: ['web'] }]` when api
 * waits for web there. `work` is what's in each repository.
 */
function changesOf(work, said) {
  const pieces = Object.entries(work).map(([repo, more]) => piece(repo, 'login', more))
  const descriptions = said.map(([title, order, without = []], index) => described({
    id: title, title, updatedAt: 100 - index, without,
    repositories: Object.entries(order).map(([name, after]) => ({ name, branch: 'login', what: '', after }))
  }))
  return Object.fromEntries(groupWork({ pieces, project, descriptions }).changes.map((change) => {
    const { tone, title, text } = nextOf(change)
    return [change.title, { repos: change.parts.map(({ repo }) => repo).join(', '), next: [tone, title, text], notes: Object.fromEntries(change.parts.map((part) => [part.repo, notesOf(part, change.parts).map((note) => note.text)])), isFinished: change.isFinished, links: nextOf(change).links.map(({ label }) => label) }]
  }))
}
const RELEASE = ['Release', { api: [], web: ['api'] }]

test('something that waits for a repository still does when that one is in a newer change', () => {
  const said = [['Payments', { api: [] }], RELEASE]
  const before = changesOf({ api: NO_PULL, web: open('web') }, said)
  assert.deepEqual([before.Release.repos, before.Release.next], ['web', ['neutral', 'web #4 waits for api', "It's part of “Payments”, and has to be merged first."]])
  assert.ok(before.Release.notes.web.includes('Waits for api in “Payments”'))
  assert.equal(before.Payments.next[1], 'Open a pull request for api')
  const ready = changesOf({ api: open('api'), web: open('web') }, said)
  assert.deepEqual([ready.Release.next[0], ready.Release.links, ready.Payments.next], ['neutral', ['api #1'], ['success', 'api #1 is ready to merge', '']])
  assert.deepEqual(changesOf({ api: merged('api'), web: open('web') }, said).Release.next, ['success', 'web #4 is ready to merge', ''])
  assert.equal(changesOf({ api: open('api', { state: 'closed' }), web: open('web') }, said).Release.next[1], 'web #4 waits for api')
})

test('and so does what the newer change took', () => {
  const work = { api: NO_PULL, web: open('web') }
  assert.deepEqual(changesOf(work, [['Payments', { web: [] }], RELEASE]).Payments.next, ['neutral', 'web #4 waits for api', "It's part of “Release”, and has to be merged first."])
  // Each of them is in another one by now.
  assert.equal(changesOf(work, [['Payments', { web: [] }], ['Sign in', { api: [] }], RELEASE]).Payments.next[2], "It's part of “Sign in”, and has to be merged first.")
})

test('something that nobody finds is still needed, also when nothing else is left of what said so', () => {
  const missing = ['warning', "Can't find login in api anymore", "“Release” says that web needs it. If that's over, ask the agent to take api out of this change."]
  const lost = changesOf({ web: open('web') }, [['Payments', { web: [] }], RELEASE])
  assert.deepEqual([Object.keys(lost), lost.Payments.next], [['Payments'], missing])
  assert.deepEqual(changesOf({ web: open('web') }, [['Payments', { web: [] }, ['api']], RELEASE]).Payments.next[0], 'success')
  // There's still something else to do before that.
  assert.equal(changesOf({ web: NO_PULL }, [['Payments', { web: [] }], RELEASE]).Payments.next[1], 'Open a pull request for web')
  const { Payments, Release } = changesOf({ web: open('web'), docs: open('docs') }, [['Payments', { web: [] }], ['Release', { api: [], docs: [], web: ['api'] }]])
  assert.deepEqual([Payments.next, Release.next[1]], [missing, "Can't find login in api anymore"])
})

test('what a newer description says about the same repositories is what counts', () => {
  const work = { api: open('api'), web: open('web') }
  // It has both of them, in any order. And then it's the only change.
  assert.deepEqual(Object.keys(changesOf(work, [['Payments', { api: [], web: [] }], RELEASE])), ['Payments'])
  assert.equal(changesOf(work, [['Payments', { api: [], web: [] }], RELEASE]).Payments.next[1], 'api #1 and web #4 are ready to merge')
  assert.equal(changesOf(work, [['Payments', { api: ['web'], web: [] }], RELEASE]).Payments.next[1], 'Merge web #4 first')
  // Somebody took api out of it again.
  assert.deepEqual(changesOf(work, [['Payments', { web: [] }, ['api']], RELEASE]).Payments.next, ['success', 'web #4 is ready to merge', ''])
  // These two want it the other way around, and neither of them is wrong for long.
  const { Payments, Newer } = changesOf(work, [['Payments', { web: [] }], ['Newer', { api: ['web'], web: [] }], ['Older', { api: [], web: ['api'] }]])
  assert.deepEqual([Payments.next[1], Newer.next[1]], ['web #4 is ready to merge', 'api #1 waits for web'])
})

test('a whole chain stays in order across several changes', () => {
  const said = [['Payments', { api: [] }], ['Release', { shared: [], api: ['shared'], web: ['api'], docs: ['web'] }]]
  const at = (...done) => {
    const { Release, Payments } = changesOf(Object.fromEntries(Object.keys(NUMBERS).map((repo) => [repo, done.includes(repo) ? merged(repo) : open(repo)])), said)
    return [Release.next, Payments.next.slice(0, 2)]
  }
  assert.deepEqual(at(), [['success', 'shared #3 is ready to merge', 'web waits for api in “Payments”.'], ['neutral', 'api #1 waits for shared']])
  assert.deepEqual(at('shared'), [['neutral', 'web #4 waits for api', "It's part of “Payments”, and has to be merged first."], ['success', 'api #1 is ready to merge']])
  assert.deepEqual(at('shared', 'api')[0], ['success', 'Merge web #4 next', 'docs waits for it.'])
  assert.deepEqual(at('shared', 'api', 'web')[0], ['success', 'Merge docs #2 now', "It's the last step."])
  // One that waits for both kinds.
  const both = changesOf({ api: open('api'), shared: open('shared'), web: open('web') }, [['Payments', { api: [] }], ['Release', { shared: [], api: [], web: ['shared', 'api'] }]])
  assert.deepEqual(both.Release.next, ['success', 'Merge shared #3 first', 'web waits for it. web also waits for api in “Payments”.'])
})

test('says when something was merged before what it needs in another change', () => {
  const said = [['Payments', { api: [] }], RELEASE]
  const now = (api) => {
    const { Release: { next, notes, isFinished } } = changesOf({ api, web: merged('web') }, said)
    return [isFinished, next, notes.web[0]]
  }
  assert.deepEqual(now(open('api')), [false, ['warning', 'web was merged too soon', "It needs api in “Payments”, which isn't in yet."], 'Merged before api in “Payments”'])
  assert.deepEqual(now(merged('api')).slice(0, 2), [true, ['success', 'Merged', '']])
  // Nobody knows about this one, and that one doesn't come anymore.
  for (const api of [{ ...NO_PULL, github: 'unknown' }, open('api', { state: 'closed' })]) assert.equal(now(api)[0], true)
})

test('the order also counts for a repository that is in the change for another reason', () => {
  // Somebody renamed the branch of web, so only its name says that it belongs here.
  const pieces = [piece('api', 'login', NO_PULL), piece('web', 'login', open('web'))]
  const repositories = [{ name: 'api', branch: 'login', what: 'x', after: [] }, { name: 'web', branch: 'old', what: 'Shows it', after: ['api'] }]
  const { changes: [change, ...others] } = groupWork({ pieces, project, descriptions: [described({ repositories })] })
  assert.deepEqual([others, change.parts.map(({ repo, how, what, after }) => [repo, how, what, after])], [[], [['api', 'described', 'x', []], ['web', 'name', null, [change.parts[0].id]]]])
})
