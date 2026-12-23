// What somebody said about the order still counts when a newer description has one of the repositories.
import assert from 'node:assert/strict'
import test from 'node:test'
import { groupWork } from '../src/changes.mjs'
import { nextOf, notesOf, reasonOf } from '../src/view.mjs'
import { pull } from './helpers.mjs'
import { described, original, piece, project, run } from './pieces.mjs'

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
    return [change.title, { repos: change.parts.map(({ repo }) => repo).join(', '), next: [tone, title, text], reason: reasonOf(change), notes: Object.fromEntries(change.parts.map((part) => [part.repo, notesOf(part, change.parts).map((note) => note.text)])), isFinished: change.isFinished, links: nextOf(change).links.map(({ label }) => label) }]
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

test('a change is only merged when everything that it names is, also what a newer one has', () => {
  const said = [['Payments', { api: [] }], ['Release', { api: [], web: [] }]]
  const at = (api, web = merged('web')) => {
    const { Release } = changesOf({ api, web }, said)
    return [Release.next, Release.isFinished]
  }
  const without = "It's also about api in “Payments”, which isn't merged yet."
  for (const api of [NO_PULL, open('api'), open('api', { state: 'closed' }), { ...merged('api'), uncommitted: 1 }]) assert.deepEqual(at(api), [['neutral', 'Merged', without], true])
  assert.deepEqual(at(merged('api')), [['success', 'Merged', ''], true])
  assert.deepEqual(at(open('api'), open('web', { state: 'closed' }))[0], ['neutral', 'Closed', `It wasn't merged. ${without}`])
  // Before that, it says where to look for it.
  const before = changesOf({ api: open('api'), web: open('web') }, said).Release
  assert.deepEqual([before.next, before.reason], [['success', 'web #4 is ready to merge', ''], 'api was in here too, until an agent described it in “Payments”.'])
  // Two of them, in two changes.
  const [all, both] = [{ api: open('api'), docs: open('docs'), shared: open('shared'), web: merged('web') }, ['Release', { api: [], docs: [], shared: [], web: [] }]]
  assert.deepEqual(changesOf(all, [['Payments', { api: [], docs: [] }], ['Export', { shared: [] }], both]).Release.next, ['neutral', 'Merged', "It's also about api and docs in “Payments”, and shared in “Export”, which aren't merged yet."])
  assert.equal(changesOf(all, [['Payments', { api: [], docs: [] }], ['Export', { shared: [] }], both]).Release.reason, 'api and docs were in here too, until an agent described them in “Payments”. shared was in here too, until an agent described it in “Export”.')
  // What somebody took out is nobody's business anymore, and what's left of a chain isn't the last step.
  assert.deepEqual(changesOf({ api: open('api'), web: merged('web') }, [['Payments', { api: [] }], ['Release', { web: [] }, ['api']]]).Release.next, ['success', 'Merged', ''])
  assert.deepEqual(changesOf({ api: open('api'), docs: merged('docs'), web: open('web') }, [['Payments', { api: [] }], ['Release', { api: [], docs: [], web: ['docs'] }]]).Release.next, ['success', 'Merge web #4 now', "It's the last step here."])
})

test('and so does what the newer change took', () => {
  const work = { api: NO_PULL, web: open('web') }
  assert.deepEqual(changesOf(work, [['Payments', { web: [] }], RELEASE]).Payments.next, ['neutral', 'web #4 waits for api', "It's part of “Release”, and has to be merged first."])
  // Each of them is in another one by now.
  assert.equal(changesOf(work, [['Payments', { web: [] }], ['Sign in', { api: [] }], RELEASE]).Payments.next[2], "It's part of “Sign in”, and has to be merged first.")
})

test('a review that goes on is about everything that its lead described, also when somebody described some of that again', () => {
  const says = (...names) => names.map((name) => ({ name, branch: 'login', what: '', after: [] }))
  const descriptions = [
    described({ id: 'payments', title: 'Payments', chats: [{ id: 'other', at: 9 }], updatedAt: 9, repositories: says('api') }),
    described({ id: 'release', title: 'Release', chats: [{ id: 'lead', at: 5 }], updatedAt: 5, repositories: says('api', 'web') })
  ]
  const nextIn = (more) => {
    const { changes } = groupWork({ pieces: ['api', 'web'].map((repo) => piece(repo, 'login', open(repo))), project, descriptions, runs: [run({ status: 'running', createdAt: 3, chat: 'lead', rounds: [], ...more })] })
    return Object.fromEntries(changes.map((change) => [change.title, nextOf(change).title]))
  }
  assert.deepEqual(nextIn(), { Payments: 'Claude is on it', Release: 'Claude is on it' })
  const ready = { Payments: 'api #1 is ready to merge', Release: 'web #4 is ready to merge' }
  // It said that before this task, or the task is over.
  for (const more of [{ createdAt: 7 }, { status: 'failed' }]) assert.deepEqual(nextIn(more), ready)
  // Nothing at all is left in its own change.
  descriptions[1] = described({ ...descriptions[1], repositories: says('api') })
  assert.deepEqual(nextIn(), { Payments: 'Claude is on it' })
})

test('a new word about one repository says nothing new about the others', () => {
  const pieces = ['api', 'docs', 'web'].map((repo) => piece(repo, 'login', open(repo)))
  /** Two descriptions, with what each one says about a repository: when, what it waits for, and when somebody said that. */
  const waiting = (...said) => {
    const descriptions = said.map(([title, updatedAt, parts, without = []]) => described({ id: title, title, updatedAt, without, repositories: Object.entries(parts).map(([name, [at, after = [], orderAt = at]]) => ({ name, branch: 'login', what: '', after, at, orderAt })) }))
    const named = pieces.filter(({ repo }) => said.some(([, , parts]) => parts[repo]))
    return Object.fromEntries(groupWork({ pieces: named, project, descriptions }).changes.map((change) => [change.title, change.parts.map((part) => [part.repo, ...notesOf(part, change.parts).map(({ text }) => text).filter((text) => text.startsWith('Waits'))].join(': ')).sort().join(', ')]))
  }
  const older = ['Release', 5, { docs: [5, ['web']], web: [5] }]
  // Somebody described all three first. Since then, only what api adds is new there.
  assert.deepEqual(waiting(['Payments', 9, { api: [9], docs: [1], web: [1] }], older), { Payments: 'api', Release: 'docs: Waits for web, web' })
  // Now docs is part of it again. That doesn't say anything about what it waits for.
  assert.deepEqual(waiting(['Payments', 9, { api: [1], docs: [9, [], 1], web: [1] }], older), { Payments: 'api, docs: Waits for web in “Release”', Release: 'web' })
  assert.deepEqual(waiting(['Payments', 9, { api: [1], docs: [9], web: [1] }], older), { Payments: 'api, docs', Release: 'web' })
  // An order that somebody still stands by is newer than one that doesn't need any.
  assert.deepEqual(waiting(['Payments', 9, { docs: [9, ['web'], 1], web: [1] }], ['Release', 5, { docs: [5], web: [5] }]), { Payments: 'docs: Waits for web in “Release”', Release: 'web' })
  // The same goes for what somebody took out.
  const out = (at, docs) => waiting(['Payments', 9, { api: [9], docs }, [{ name: 'web', at }]], older)
  assert.deepEqual([out(2, [1]), out(2, [9, [], 1])], [{ Payments: 'api', Release: 'docs: Waits for web, web' }, { Payments: 'api, docs: Waits for web in “Release”', Release: 'web' }])
  assert.deepEqual([out(8, [1]), out(2, [9])], [{ Payments: 'api', Release: 'docs, web' }, { Payments: 'api, docs', Release: 'web' }])
})

const says = (name, branch, after = []) => ({ name, branch, what: '', after })
/** What each branch waits for. */
const notesIn = (descriptions, ...pieces) => Object.fromEntries(groupWork({ pieces, project, descriptions }).changes.flatMap(({ parts }) => parts.map((part) => [`${part.repo} ${part.branch}`, notesOf(part, parts).map(({ text }) => text).filter((text) => text.startsWith('Waits')).join('')])))

test('what an agent left behind needs the same as before, and nobody needs that one', () => {
  const [api, web] = [piece('api', 'login'), piece('web', 'login', open('web'))]
  const next = piece('api', 'next', NO_PULL)
  const goingOn = (now, before) => [described({ updatedAt: 2, repositories: now, earlier: [{ updatedAt: 1, repositories: before }] })]
  assert.deepEqual(notesIn(goingOn([says('api', 'next'), says('web', 'login')], [says('api', 'login', ['web']), says('web', 'login')]), next, api, web), { 'api login': 'Waits for web in “Rename the seller”', 'api next': '', 'web login': '' })
  assert.deepEqual(notesIn(goingOn([says('api', 'next'), says('web', 'login')], [says('api', 'login'), says('web', 'login', ['api'])]), next, api, web), { 'api login': '', 'api next': '', 'web login': '' })
  // It has the branch name of the others there, so it can be a part of it. That's a guess, and somebody said it the other way around.
  const newer = described({ id: 'next', title: 'Next', updatedAt: 3, repositories: [says('api', 'next')] })
  assert.deepEqual(notesIn([newer, ...goingOn([says('api', 'next'), says('web', 'login', ['api'])], [says('api', 'login', ['web']), says('web', 'login')])], next, api, web), { 'api login': 'Waits for web', 'api next': '', 'web login': 'Waits for api in “Next”' })
  assert.deepEqual(notesIn([newer, ...goingOn([says('api', 'next'), says('web', 'login', ['api'])], [says('docs', 'login')])], next, api, web), { 'api login': '', 'api next': '', 'web login': 'Waits for api in “Next” and api' })
})

test('what somebody merged by hand after an agent left it was still too soon', () => {
  const inMain = { hasLanded: true, isEmpty: true, files: [], commits: [] }
  const [api, docs, next] = [piece('api', 'login', open('api')), piece('docs', 'login', open('docs')), piece('web', 'next', NO_PULL)]
  // web is in, and what it needs isn't.
  const first = described({ id: 'first', title: 'First', updatedAt: 1, repositories: [says('web', 'login'), says('docs', 'login', ['web'])] })
  const second = described({ id: 'second', title: 'Second', updatedAt: 3, repositories: [says('api', 'login'), says('web', 'next')], earlier: [{ updatedAt: 2, repositories: [says('api', 'login'), says('web', 'login', ['api'])] }] })
  assert.deepEqual(notesIn([second, first], api, docs, piece('web', 'login', inMain), next), { 'api login': '', 'web next': '', 'web login': '', 'docs login': 'Waits for api in “Second”' })
  // The one that needs it can also be what the agent left.
  const older = described({ id: 'older', title: 'Older', updatedAt: 1, repositories: [says('docs', 'login'), says('api', 'login', ['docs'])] })
  const goingOn = described({ id: 'again', title: 'Again', updatedAt: 3, repositories: [says('api', 'again'), says('web', 'next')], earlier: [{ updatedAt: 2, repositories: [says('api', 'login'), says('web', 'login', ['api'])] }] })
  assert.deepEqual(notesIn([goingOn, older], piece('api', 'login', inMain), piece('api', 'again', NO_PULL), docs, piece('web', 'login', open('web')), next), { 'api again': '', 'web login': 'Waits for docs in “Older”', 'web next': '', 'api login': '', 'docs login': '' })
})

test('what an agent said about a branch that it left is only a guess about the next one', () => {
  const [api, docs, web] = ['api', 'docs', 'web'].map((repo) => piece(repo, 'login', open(repo)))
  const goingOn = (now, before, more) => described({ updatedAt: 3, repositories: now, earlier: [{ updatedAt: 2, repositories: before }], ...more })
  const earlier = (...repositories) => described({ id: 'earlier', title: 'Earlier', updatedAt: 1, repositories })
  // api was on another branch when it had to wait for web, and nothing is left of that one.
  const turned = goingOn([says('api', 'login'), says('web', 'next')], [says('api', 'before', ['web']), says('web', 'login')])
  const next = piece('web', 'next', NO_PULL)
  assert.deepEqual(notesIn([turned], api, web, next), { 'api login': 'Waits for web on login', 'web login': '', 'web next': '' })
  assert.deepEqual(notesIn([turned, earlier(says('api', 'login'), says('web', 'login', ['api']))], api, web, next), { 'api login': '', 'web login': 'Waits for api', 'web next': '' })
  // Without a word about the order there, it says nothing about what somebody said before.
  const silent = goingOn([says('api', 'login'), says('docs', 'login')], [says('api', 'before'), says('docs', 'login'), says('web', 'login')])
  assert.deepEqual(notesIn([silent, earlier(says('api', 'login', ['web']), says('web', 'login'))], api, docs, web), { 'api login': 'Waits for web', 'docs login': '', 'web login': '' })
  // And in the same words, what's about these branches comes first.
  const circle = goingOn([says('api', 'login'), says('web', 'login', ['api'])], [says('api', 'before', ['docs']), says('docs', 'login', ['web']), says('web', 'login')])
  assert.deepEqual(notesIn([circle], api, docs, web), { 'api login': '', 'docs login': 'Waits for web', 'web login': 'Waits for api' })
})

test('an agent that goes on in one repository and keeps the branch in another one stands by the order of both', () => {
  const sets = (...all) => described({ updatedAt: 9, repositories: all[0], earlier: all.slice(1).map((repositories, index) => ({ updatedAt: 8 - index, repositories })) })
  const other = (order) => described({ id: 'other', title: 'Other', updatedAt: order.length ? 1 : 5, repositories: [says('docs', 'login', order), says('web', 'login')] })
  const [docs, next] = [piece('docs', 'login', open('docs')), piece('docs', 'next', NO_PULL)]
  const kept = sets([says('docs', 'next'), says('web', 'login')], [says('docs', 'login', ['web']), says('web', 'login')])
  // It doesn't matter what became of web: nobody left that one.
  for (const more of [NO_PULL, { ...NO_PULL, commits: [], isEmpty: true }, open('web', { state: 'closed' }), open('web')]) {
    const { 'docs login': note, 'docs next': none } = notesIn([kept, described({ id: 'older', title: 'Older', updatedAt: 1, repositories: [says('docs', 'login'), says('web', 'login')] })], docs, next, piece('web', 'login', more))
    assert.deepEqual([note, none], ['Waits for web', ''], JSON.stringify(more))
  }
  // Somebody who came back to a branch didn't leave it either.
  const back = sets([says('docs', 'next'), says('web', 'login')], [says('docs', 'next'), says('web', 'aside')], [says('docs', 'login', ['web']), says('web', 'login')])
  assert.equal(notesIn([back, other([])], docs, next, piece('web', 'login', NO_PULL), piece('web', 'aside', NO_PULL))['docs login'], 'Waits for web')
  // What somebody said about these two comes before a guess, also when another branch is between them.
  const circle = sets([says('api', 'login', ['docs']), says('docs', 'next'), says('web', 'login', ['docs', 'api'])], [says('api', 'before', ['web', 'docs']), says('docs', 'login', ['web']), says('web', 'login')])
  assert.deepEqual(notesIn([circle], piece('api', 'login', open('api')), docs, next, piece('web', 'login', NO_PULL)), { 'api login': 'Waits for docs on next', 'docs login': 'Waits for web', 'docs next': '', 'web login': 'Waits for docs on next and api' })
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
  assert.deepEqual(at(), [['success', 'Merge shared #3 first', 'web and docs wait for it. web also waits for api in “Payments”.'], ['neutral', 'api #1 waits for shared']])
  // Several in the same change are named together, and what's right here isn't mixed up with them.
  const wide = changesOf({ api: open('api'), docs: open('docs'), shared: open('shared'), web: open('web') }, [['Payments', { api: [], docs: [] }], ['Release', { api: [], docs: [], shared: [], web: ['api', 'docs', 'shared'] }]]).Release
  assert.deepEqual([wide.next[2], wide.notes.web.at(-1)], ['web waits for it. web also waits for api and docs in “Payments”.', 'Waits for api and docs in “Payments”, and shared'])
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
  const others = [{ ...NO_PULL, github: 'unknown' }, open('api', { state: 'closed' })]
  for (const api of others) assert.equal(now(api)[0], true)
  // What comes after that still needs it.
  const after = (order) => changesOf({ api: order.api, docs: open('docs'), web: merged('web') }, [['Release', { web: [], docs: ['web'] }], ['Payments', { api: [], web: ['api'] }]]).Release
  for (const api of others) assert.deepEqual([after({ api }).next, after({ api }).notes.docs.at(-1)], [['neutral', 'docs #2 waits for api', "It's part of “Payments”, and has to be merged first."], 'Waits for api in “Payments”'])
  assert.deepEqual(after({ api: merged('api') }).next, ['success', 'Merge docs #2 now', "It's the last step."])
  const inOne = changesOf({ api: others[0], docs: open('docs'), web: merged('web') }, [['Release', { api: [], web: ['api'], docs: ['web'] }]]).Release
  assert.deepEqual([inOne.next[1], inOne.notes.docs.at(-1)], ['No word from GitHub about api', 'Waits for api'])
})

test('the order also counts for a repository that is in the change for another reason', () => {
  // Somebody renamed the branch of web, so only its name says that it belongs here.
  const pieces = [piece('api', 'login', NO_PULL), piece('web', 'login', open('web'))]
  const repositories = [{ name: 'api', branch: 'login', what: 'x', after: [] }, { name: 'web', branch: 'old', what: 'Shows it', after: ['api'] }]
  const { changes: [change, ...others] } = groupWork({ pieces, project, descriptions: [described({ repositories })] })
  assert.deepEqual([others, change.parts.map(({ repo, how, what, after }) => [repo, how, what, after])], [[], [['api', 'described', 'x', []], ['web', 'name', null, [change.parts[0].id]]]])
})
