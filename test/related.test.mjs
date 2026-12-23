import assert from 'node:assert/strict'
import test from 'node:test'
import { groupWork } from '../src/changes.mjs'
import { relatedTo } from '../src/related.mjs'
import { pull } from './helpers.mjs'
import { described, piece, project } from './pieces.mjs'

/** A change with a pull request in each of these, one after the other. */
const pieceOf = (repo, index, more = {}) => piece(repo, 'rename', { isAway: true, pull: pull({ number: index + 1, repo: `example/${repo}`, ...more }) })
function changeOf(names, { title = 'Rename the seller', hasOrder = true, by = 'described', pulls = {} } = {}) {
  const pieces = names.map((repo, index) => (pulls[repo]?.pull === null ? piece(repo, 'rename', pulls[repo]) : pieceOf(repo, index, pulls[repo])))
  const repositories = names.map((name, index) => ({ name, branch: 'rename', what: '', after: hasOrder && index ? [names[index - 1]] : [] }))
  return groupWork({ pieces, project, descriptions: by === 'described' ? [described({ title, repositories })] : [] }).changes[0]
}
const seenBy = (all) => new Map(Object.entries(all).map(([name, who]) => [`example/${name}`, who]))
const lines = (related) => related?.text.split('\n')
const waitsFor = (name) => `${name} has to be merged before some of these and can't be in there`

test('tells the readers of one pull request about the others', () => {
  const change = changeOf(['shared', 'api', 'web'])
  const visibility = seenBy({ shared: 'private', api: 'private', web: 'internal' })
  assert.deepEqual(lines(relatedTo(change, change.parts[1], visibility)), [
    '<!-- monorepofy: related pull requests -->',
    'Part of **Rename the seller**. Merge in this order:',
    '',
    '1. example/shared#1',
    '2. example/api#2 (this one)',
    '3. example/web#3',
    '<!-- /monorepofy -->'
  ])
  // GitHub counts the lines itself, so the ones that can go at the same time are on the same one.
  const wide = groupWork({
    pieces: ['api', 'docs', 'web'].map((repo, index) => pieceOf(repo, index)), project,
    descriptions: [described({ repositories: ['api', 'docs', 'web'].map((name) => ({ name, branch: 'rename', what: '', after: name === 'api' ? [] : ['api'] })) })]
  }).changes[0]
  assert.deepEqual(lines(relatedTo(wide, wide.parts[2], seenBy({ api: 'private', docs: 'private', web: 'private' }))).slice(3, -1), ['1. example/api#1', '2. example/docs#2 and example/web#3 (this one)'])
  const loose = changeOf(['api', 'web'], { hasOrder: false })
  assert.deepEqual(lines(relatedTo(loose, loose.parts[0], visibility)).slice(1, -1), ['Part of **Rename the seller**. The pull requests belong together:', '', '- example/api#1 (this one)', '- example/web#2'])
})

test('a public pull request never names what only some people know about', () => {
  const change = changeOf(['shared', 'api', 'web'])
  const mixed = seenBy({ shared: 'public', api: 'private', web: 'public' })
  const [forShared, forApi] = change.parts.map((part) => relatedTo(change, part, mixed))
  assert.doesNotMatch(forShared.text, /api|Rename/)
  // Neither does it tell anybody to merge web while api isn't in.
  assert.deepEqual([forShared.leftOut, forShared.noOrder, lines(forShared).slice(1, -1)], [['api'], waitsFor('api'), ['Part of a change in several repositories. The pull requests belong together:', '', '- example/shared#1 (this one)', '- example/web#3']])
  assert.match(forApi.text, /example\/shared#1[^]*example\/api#2 \(this one\)[^]*example\/web#3/)
  // Once that's merged, or when nothing in there waits for it, the order is right without it.
  const inOrder = [['api'], '', ['Part of a change in several repositories. Merge in this order:', '', '1. example/shared#1 (this one)', '2. example/web#3']]
  const merged = changeOf(['shared', 'api', 'web'], { pulls: { api: { state: 'merged' } } })
  const last = changeOf(['shared', 'web', 'api'], { pulls: { web: { number: 3 }, api: { number: 2 } } })
  for (const it of [merged, last]) {
    const related = relatedTo(it, it.parts[0], mixed)
    assert.deepEqual([related.leftOut, related.noOrder, lines(related).slice(1, -1)], inOrder)
  }
  // Nobody knows who can read this one, so it could be everybody.
  assert.equal(relatedTo(change, change.parts[0], seenBy({ api: 'private', web: 'private' })), null)
})

test('a title is only for people who can know every part of the change', () => {
  const title = 'Connect confidential-payroll'
  const parts = { payroll: { pull: null, slug: 'example/payroll' } }
  const change = changeOf(['payroll', 'api', 'web'], { title, pulls: parts })
  const textsFor = (visibility) => change.parts.slice(1).map((part) => relatedTo(change, part, seenBy(visibility)))
  // Without a pull request, nothing else tells that it's part of this. And nobody asked whether everybody can read the title.
  for (const payroll of ['private', 'internal', undefined, 'public']) {
    for (const { text, leftOut } of textsFor({ payroll, api: 'public', web: 'public' })) {
      assert.doesNotMatch(text, /payroll/i)
      assert.match(text, /Part of a change in several repositories/)
      assert.deepEqual(leftOut, payroll === 'public' ? [] : ['payroll'])
    }
  }
  // Everybody in the company can read these.
  for (const { text, leftOut } of textsFor({ payroll: 'private', api: 'internal', web: 'internal' })) assert.deepEqual([/payroll/i.test(text), leftOut], [false, ['payroll']])
  for (const { text, leftOut } of textsFor({ payroll: 'internal', api: 'internal', web: 'internal' })) assert.deepEqual([text.includes(title), leftOut], [true, []])
  for (const { text } of textsFor({ payroll: 'private', api: 'private', web: 'private' })) assert.ok(text.includes(title))
  // One of them is for more people than the other.
  assert.deepEqual(textsFor({ payroll: 'private', api: 'internal', web: 'private' }).map((related) => related?.leftOut ?? null), [null, []])
})

test('a title is for nobody who can not know about a part that is in another change by now', () => {
  const say = (title, updatedAt, names) => described({ id: title, title, updatedAt, repositories: names.map((name) => ({ name, branch: 'rename', what: '', after: [] })) })
  const textFor = (payroll, pulls = {}) => {
    const pieces = ['payroll', 'api', 'web'].map((name, index) => (pulls[name] === null ? piece(name, 'rename') : pieceOf(name, index)))
    const { changes } = groupWork({ pieces, project, descriptions: [say('Connect confidential-payroll', 1, ['payroll', 'api', 'web']), say('Newer', 2, ['payroll'])] })
    const change = changes.find(({ parts }) => parts.some(({ repo }) => repo === 'api'))
    const { text, leftOut } = relatedTo(change, change.parts[0], seenBy({ payroll, api: 'internal', web: 'internal' }), changes)
    return [/payroll/i.test(text), leftOut]
  }
  assert.deepEqual(textFor('internal'), [true, []])
  for (const pulls of [{}, { payroll: null }]) assert.deepEqual(textFor('private', pulls), [false, ['payroll']])
})

test('names a pull request by where it is, not by where its branch comes from', () => {
  const change = changeOf(['api', 'web'], { pulls: { api: { repo: 'original/api', from: 'example/api' } } })
  assert.match(relatedTo(change, change.parts[1], seenBy({ api: 'private', web: 'private' })).text, /1\. original\/api#1\n2\. example\/web#2 \(this one\)/)
  // What counts is who can read it there.
  assert.equal(relatedTo(change, change.parts[0], seenBy({ api: 'private', web: 'private' })), null)
})

const forAll = seenBy(Object.fromEntries(['api', 'billing', 'core', 'docs', 'shared', 'shop', 'web'].map((name) => [name, 'private'])))

test('leaves out what was closed, and says no order that would be wrong without it', () => {
  const said = (closed) => {
    const change = changeOf(['shared', 'api', 'web'], { pulls: { [closed]: { state: 'closed' } } })
    return change.parts.map((part) => {
      const related = relatedTo(change, part, forAll)
      return related && [related.noOrder, ...lines(related).slice(3, -1)]
    })
  }
  assert.deepEqual(said('shared'), [null, [waitsFor('shared'), '- example/api#2 (this one)', '- example/web#3'], [waitsFor('shared'), '- example/api#2', '- example/web#3 (this one)']])
  assert.deepEqual(said('web'), [['', '1. example/shared#1 (this one)', '2. example/api#2'], ['', '1. example/shared#1', '2. example/api#2 (this one)'], null])
})

test("says no order while something in between has no pull request yet", () => {
  const change = changeOf(['shared', 'api', 'web'], { pulls: { api: { pull: null, slug: 'example/api' } } })
  const related = relatedTo(change, change.parts[2], forAll)
  assert.deepEqual([related.leftOut, related.noOrder, lines(related).slice(3, -1)], [[], waitsFor('api'), ['- example/shared#1', '- example/web#3 (this one)']])
})

test('what goes in between can belong to another change by now', () => {
  const names = ['shop', 'api', 'web', 'docs', 'billing', 'core']
  /** The order was shop, api, web, docs. Then somebody described api together with something else, which can wait for more. */
  const textFor = (repo, { pulls = {}, visibility = forAll, needsCore = false } = {}) => {
    const say = (title, updatedAt, order) => described({ id: title, title, updatedAt, repositories: Object.entries(order).map(([name, after]) => ({ name, branch: 'rename', what: '', after })) })
    const descriptions = [say('Release', 1, { shop: [], api: ['shop'], web: ['api'], docs: ['web'] }), say('Billing', 2, { billing: [], api: needsCore ? ['core'] : [], ...(needsCore && { core: [] }) }), say('Core', 3, { core: [] })]
    const { changes } = groupWork({ pieces: names.map((name, index) => (pulls[name]?.pull === null ? piece(name, 'rename', pulls[name]) : pieceOf(name, index, pulls[name]))), project, descriptions })
    const change = changes.find(({ parts }) => parts.some((part) => part.repo === repo))
    const related = relatedTo(change, change.parts.find((part) => part.repo === repo), visibility, changes)
    return related && [related.noOrder, lines(related)[1], ...lines(related).slice(3, -1)]
  }
  const release = (how) => `Part of **Release**. ${how}:`
  assert.deepEqual(textFor('web'), ['', release('Merge in this order'), '1. example/shop#1', '2. example/api#2 (from another change)', '3. example/web#3 (this one)', '4. example/docs#4'])
  assert.deepEqual(textFor('api'), ['', 'Part of **Billing**. Merge in this order:', '1. example/billing#5 and example/shop#1 (from another change)', '2. example/api#2 (this one)'])
  assert.deepEqual(textFor('docs', { needsCore: true }).slice(2), ['1. example/shop#1 and example/core#6 (from another change)', '2. example/api#2 (from another change)', '3. example/web#3', '4. example/docs#4 (this one)'])
  // Once it's in, the rest still has its order.
  assert.deepEqual(textFor('web', { pulls: { api: { state: 'merged' } } }).slice(2), ['1. example/shop#1', '2. example/web#3 (this one)', '3. example/docs#4'])
  assert.deepEqual(textFor('web', { pulls: { api: { state: 'merged' } }, needsCore: true }).slice(2), ['1. example/shop#1 and example/core#6 (from another change)', '2. example/web#3 (this one)', '3. example/docs#4'])
  // Without a word about it, there's no order.
  const without = [waitsFor('api in “Billing”'), release('The pull requests belong together'), '- example/shop#1', '- example/web#3 (this one)', '- example/docs#4']
  assert.deepEqual(textFor('web', { pulls: { api: { state: 'closed' } } }), without)
  assert.deepEqual(textFor('web', { pulls: { api: { pull: null, slug: 'example/api' } } }), without)
  const mostlyPublic = seenBy({ api: 'private', billing: 'public', core: 'public', docs: 'public', shop: 'public', web: 'public' })
  assert.deepEqual(textFor('web', { visibility: mostlyPublic }), [without[0], 'Part of **Release**. The pull requests belong together:'.replace('**Release**', 'a change in several repositories'), ...without.slice(2)])
})

test('only links what an agent described, and only when there are others', () => {
  const guess = changeOf(['api', 'web'], { by: 'name' })
  assert.equal(relatedTo(guess, guess.parts[0], seenBy({ api: 'private', web: 'private' })), null)
  const alone = changeOf(['api'])
  assert.equal(relatedTo(alone, alone.parts[0], seenBy({ api: 'private' })), null)
})

test('nobody gets a message because of a title', () => {
  const change = changeOf(['api', 'web'], { title: 'Thank @somebody for #12 <img src=x>' })
  const { text } = relatedTo(change, change.parts[0], seenBy({ api: 'private', web: 'private' }))
  assert.match(text, /Thank @\u200bsomebody for \\#12 \\<img src=x\\>/)
})
