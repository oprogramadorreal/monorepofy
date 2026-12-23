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
  assert.deepEqual([forShared.leftOut, lines(forShared).slice(1, -1)], [['api'], ['Part of a change in several repositories. Merge in this order:', '', '1. example/shared#1 (this one)', '2. example/web#3']])
  assert.match(forApi.text, /example\/shared#1[^]*example\/api#2 \(this one\)[^]*example\/web#3/)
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

test('names a pull request by where it is, not by where its branch comes from', () => {
  const change = changeOf(['api', 'web'], { pulls: { api: { repo: 'original/api', from: 'example/api' } } })
  assert.match(relatedTo(change, change.parts[1], seenBy({ api: 'private', web: 'private' })).text, /1\. original\/api#1\n2\. example\/web#2 \(this one\)/)
  // What counts is who can read it there.
  assert.equal(relatedTo(change, change.parts[0], seenBy({ api: 'private', web: 'private' })), null)
})

test('leaves out what was closed', () => {
  const change = changeOf(['shared', 'api', 'web'], { pulls: { shared: { state: 'closed' } } })
  const visibility = seenBy({ shared: 'private', api: 'private', web: 'private' })
  assert.deepEqual([relatedTo(change, change.parts[0], visibility), lines(relatedTo(change, change.parts[2], visibility)).slice(3, -1)], [null, ['1. example/api#2', '2. example/web#3 (this one)']])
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
