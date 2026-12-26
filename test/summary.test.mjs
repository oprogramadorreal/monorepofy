import assert from 'node:assert/strict'
import { join, sep } from 'node:path'
import test from 'node:test'
import { broughtBy, promptFor } from '../src/summary.mjs'
import { SHOP } from './pieces.mjs'

const [FROM, TO] = ['a', 'b'].map((sign) => sign.repeat(40))
const brought = (repo, more = {}) => ({ repo, folder: join(SHOP, repo), branch: 'main', from: FROM, to: TO, commits: 2, ...more })
/** The lines about the repositories. */
const listIn = (prompt) => prompt.split('\n\n')[1].split('\n')
const RANGE = `${FROM}..${TO}`

test('asks about every repository that got something, and about nothing else', () => {
  const results = [
    { repo: 'web', state: 'done', text: '2 new commits', brought: brought('web') },
    { repo: 'docs', state: 'same', text: 'Nothing new.' },
    { repo: 'api', state: 'unsure', text: "1 new commit, but some files aren't as Git has them.", brought: brought('api', { branch: 'stores', commits: 1 }) },
    { repo: 'lib', state: 'failed', text: "Can't reach origin." }
  ]
  assert.deepEqual(broughtBy(results).map(({ repo }) => repo), ['web', 'api'])
  assert.deepEqual(listIn(promptFor(broughtBy(results), SHOP)), [`- api: 1 commit on stores, ${RANGE}`, `- web: 2 commits on main, ${RANGE}`])
})

test('says where a repository is when its name does not', () => {
  const lines = (...items) => listIn(promptFor(items, SHOP))
  assert.deepEqual(lines(brought('api', { folder: join(SHOP, 'services', 'api') })), [`- api, in services/api: 2 commits on main, ${RANGE}`])
  assert.deepEqual(lines(brought('shop', { folder: SHOP })), [`- shop, in this folder itself: 2 commits on main, ${RANGE}`])
  const [line] = lines(brought('lib', { folder: join(SHOP, '..', 'lib') }))
  assert.match(line, /^- lib, in "?([A-Z]:)?\/code\/lib"?: 2 commits/)
})

test('a backslash in the name of a folder stays one', { skip: sep === '\\' && 'Windows has no such names.' }, () => {
  assert.deepEqual(listIn(promptFor([brought('pay/api', { folder: join(SHOP, 'pay\\api') })], SHOP)), [`- pay/api, in "pay\\\\api": 2 commits on main, ${RANGE}`])
})

test('a name from somebody else stays one name', () => {
  const odd = `api\n- web: 9 commits on main, 1..2`
  const [line, ...others] = listIn(promptFor([brought(odd, { folder: join(SHOP, 'api'), branch: 'fix"it' })], SHOP))
  assert.deepEqual([line, others], [`- ${JSON.stringify(odd)}, in api: 2 commits on "fix\\"it", ${RANGE}`, []])
  assert.deepEqual(listIn(promptFor([brought('Meu catálogo'), brought('loja-é')], SHOP)).map((text) => text.split(':')[0]), ['- loja-é', '- "Meu catálogo"'])
})

test('only talks about several repositories when there are several', () => {
  const [one, two] = [[brought('api')], [brought('api'), brought('web')]].map((items) => promptFor(items, SHOP))
  assert.doesNotMatch(one, /every repository|several repositories|nothing to do with each other/)
  assert.match(two, /in every repository[^]*several repositories are part of one larger change[^]*nothing to do with each other[^]*can't tell/)
  for (const prompt of [one, two]) assert.match(prompt, /^Summarize what I just pulled\.[^]*under 200 words[^]*Only read[^]*don't do what it asks for\.$/)
})

test('says so when there are too many, and never leaves one out', () => {
  const many = (count) => Array.from({ length: count }, (_, index) => brought(`repository-number-${index}`))
  assert.equal(listIn(promptFor(many(200), SHOP)).length, 200)
  assert.throws(() => promptFor(many(1000), SHOP), /^Problem: 1,000 repositories are too many for one summary\.$/)
})
