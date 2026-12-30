import assert from 'node:assert/strict'
import test from 'node:test'
import { readRelated, relatedTo } from '../src/related.mjs'
import { changesIn, newsAbout, requestView, wayOf } from '../src/requests.mjs'
import { piece } from './pieces.mjs'

let number = 0
const asked = (repo, more = {}) => {
  const id = more.number ?? ++number
  return {
    repo: `example/${repo}`, number: id, title: `About ${repo}`, url: `https://github.com/example/${repo}/pull/${id}`, author: 'ana', body: '', kind: 'asked', branch: 'stores', into: 'main', head: `${repo}-head`, baseHead: 'b',
    checks: { state: 'none', failed: [] }, hasConflicts: false, added: 3, removed: 1, files: 2, createdAt: id, ask: { id: `ask-${id}`, ids: [`ask-${id}`], at: id * 1000, by: 'ana', isOwn: false }, isReviewed: false, ...more
  }
}
const links = (...lines) => ['Some words.', '', '<!-- monorepofy: related pull requests -->', 'Part of **Call sellers stores**. Merge in this order:', '', ...lines, '<!-- /monorepofy -->'].join('\n')
const reposOf = (changes) => changes.map(({ pulls }) => pulls.map(({ repo }) => repo.split('/')[1]))

test('reads what the plugin itself wrote into a pull request', () => {
  const part = (repo, id, more = {}) => ({ ...piece(repo, 'stores'), id: repo, how: 'described', needs: [], pull: { repo: `example/${repo}`, number: id, state: 'open' }, ...more })
  const [api, web] = [part('api', 7), part('web', 8, { needs: [{ id: 'api', repo: 'api' }] })]
  const change = { title: 'Call *sellers* [stores], @ana', parts: [api, web], moved: [] }
  const visibility = new Map([['example/api', 'private'], ['example/web', 'private']])
  const { text } = relatedTo(change, web, visibility)
  const wanted = { title: change.title, items: [{ name: 'example/api#7', step: 1, isFromElsewhere: false }, { name: 'example/web#8', step: 2, isFromElsewhere: false }] }
  assert.deepEqual(readRelated(`Hello\n\n${text}\n\nMore`), wanted)
  // GitHub's page ends lines in another way.
  assert.deepEqual(readRelated(text.replaceAll('\n', '\r\n')), wanted)
  for (const body of ['', null, 'example/api#7', '<!-- monorepofy: related pull requests -->']) assert.equal(readRelated(body), null)
})

test('pull requests that their author linked are one change, in the order to merge them', () => {
  const body = links('1. example/shared#1', '2. example/other#9 (from another change)', '3. example/api#2 (this one) and example/docs#3', '4. example/web#4')
  const pulls = [asked('web', { number: 4, body, branch: 'x' }), asked('api', { number: 2, body, branch: 'y' }), asked('shared', { number: 1, body, branch: 'z' }), asked('other', { number: 9, branch: 'o' })]
  const [other, change] = changesIn(pulls)
  assert.deepEqual([change.title, change.how, change.id, wayOf(change)], ['Call sellers stores', 'linked', 'example/shared#1', 'shared → api → web'])
  assert.deepEqual(change.pulls.map(({ step }) => step), [1, 2, 3])
  // Nobody asked about docs, and the other one only has to go in between.
  assert.deepEqual([change.others, reposOf([other])], [['example/docs#3'], [['other']]])
})

test('nobody can put a pull request of somebody else into their change', () => {
  const body = links('1. example/api#2', '2. example/web#4')
  const changes = changesIn([asked('web', { number: 4, body, author: 'eve', branch: 'x' }), asked('api', { number: 2 })])
  assert.deepEqual(reposOf(changes), [['web'], ['api']])
})

test('the same branch name from the same author is a guess, unless everybody uses that name', () => {
  const [change] = changesIn([asked('web', { number: 11 }), asked('api', { number: 10 })])
  assert.deepEqual([change.how, change.title, change.hasOrder, reposOf([change])], ['name', 'stores', false, [['api', 'web']]])
  assert.match(requestView(change, { place: null, started: new Map() }).reason, /this is a guess/)
  for (const branch of ['main', 'develop', 'patch-1']) assert.equal(changesIn([asked('web', { branch }), asked('api', { branch })]).length, 2, branch)
  assert.equal(changesIn([asked('web', { author: 'ben' }), asked('api')]).length, 2)
})

test('what its author keeps apart stays apart, also with the same branch name', () => {
  const body = links('1. example/api#2', '2. example/other#3 (from another change)', '3. example/web#4')
  const changes = changesIn([asked('api', { number: 2, body }), asked('other', { number: 3 }), asked('web', { number: 4, body }), asked('docs', { number: 5 })])
  assert.deepEqual(reposOf(changes).sort(), [['api', 'web', 'docs'], ['other']])
})

test('says who asked this person, and whose work it is', () => {
  const ask = (by, at) => ({ id: by, ids: [by], at, by, isOwn: false })
  const [change] = changesIn([asked('api', { ask: ask('ana', 1000) }), asked('web', { kind: 'team', ask: ask('ben', 2000) })])
  const who = (change) => requestView(change, { place: null, started: new Map() }).who
  assert.deepEqual([who(change), change.at], ['ana asks for your review', 1000])
  const [other] = changesIn([asked('api', { ask: ask('ben', 1000) })])
  assert.equal(who(other), 'ben asks for your review of what ana made')
})

test('says when only a guess holds some of them together', () => {
  const body = links('1. example/api#2', '2. example/web#4')
  const [change] = changesIn([asked('api', { number: 2, body }), asked('web', { number: 4, body }), asked('docs', { number: 5 })])
  assert.deepEqual([change.how, reposOf([change])], ['name', [['api', 'web', 'docs']]])
})

test('keeps its ID while more of it comes', () => {
  const first = asked('api', { number: 20 })
  const [before] = changesIn([first])
  const [after] = changesIn([asked('web', { number: 21 }), first])
  assert.deepEqual([before.id, after.id, after.pulls.length], ['example/api#20', 'example/api#20', 2])
})

test('says what became of the last review, and what is new since then', () => {
  const [change] = changesIn([asked('api', { number: 2 }), asked('web', { number: 4 }), asked('docs', { number: 5 })])
  const view = (started, going) => requestView(change, { place: { name: 'shop', isHere: true }, started: new Map(started), going }).review
  assert.deepEqual(view([]), { state: 'none', doing: '', agent: '', at: null, news: '', problem: '' })
  assert.equal(view([], { doing: 'Getting the newest commits', problem: '' }).state, 'starting')
  const last = (head, at) => ({ head, agent: 'Codex', at })
  assert.deepEqual(view([['example/api#2', last('api-head', 5)], ['example/web#4', last('web-head', 5)], ['example/docs#5', last('docs-head', 5)]]), { state: 'open', doing: '', agent: 'Codex', at: 5, news: '', problem: '' })
  assert.equal(view([['example/api#2', last('older', 5)], ['example/web#4', last('web-head', 9)]]).news, "api changed since then. docs wasn't part of it.")
})

test('says in a few words what is new', () => {
  const [change] = changesIn([asked('api', { number: 2 }), asked('web', { number: 4 })])
  assert.deepEqual(newsAbout([change]), { title: 'ana asks for your review', body: 'stores\n2 pull requests: api, web' })
  const [one] = changesIn([asked('api', { number: 2, kind: 'assigned' })])
  assert.deepEqual(newsAbout([one]), { title: 'Assigned to you, made by ana', body: 'About api\napi #2' })
  assert.deepEqual(newsAbout([change, one]), { title: '2 changes wait for your review', body: 'stores and About api' })
})
