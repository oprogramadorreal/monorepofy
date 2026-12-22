import assert from 'node:assert/strict'
import test from 'node:test'
import { askPulls, gitHubRepo } from '../src/github.mjs'
import { fakeGitHub } from './helpers.mjs'

test('finds the repository in every kind of address', () => {
  const same = [
    'https://github.com/example/api.git', 'https://github.com/example/api', 'https://github.com/example/api/', 'http://www.github.com/example/api',
    'https://user:token@github.com/example/api.git', 'git@github.com:example/api.git', 'ssh://git@github.com/example/api.git', 'ssh://git@ssh.github.com:443/example/api.git',
    'git://github.com/example/api.git', 'git@github-work:example/api.git', 'git@github.com-work:example/api.git', 'github.com:example/api'
  ]
  for (const url of same) assert.equal(gitHubRepo(url), 'example/api', url)
  const others = ['https://gitlab.com/example/api.git', 'https://notgithub.com/example/api', 'https://github.com.evil.com/example/api', '../api', 'C:\\code\\api', '/code/api', 'https://github.com/example', '']
  for (const url of others) assert.equal(gitHubRepo(url), null, url)
})

const PULL = {
  number: 7, title: 'Rename the seller', url: 'https://github.com/example/api/pull/7', state: 'OPEN', isDraft: false, body: 'Text', mergeable: 'MERGEABLE',
  mergeStateStatus: 'CLEAN', reviewDecision: 'APPROVED', baseRefName: 'main', baseRefOid: 'b1', headRefName: 'feature', headRefOid: 'h1',
  headRepository: { nameWithOwner: 'example/api' }, additions: 3, deletions: 1, changedFiles: 2, mergedAt: null, closedAt: null, updatedAt: '2026-01-02T03:04:05Z',
  statusCheckRollup: { state: 'SUCCESS', contexts: { totalCount: 1, nodes: [{ __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS', detailsUrl: 'https://x' }] } }
}
const repo = (pulls, more = {}) => ({ nameWithOwner: 'example/api', visibility: 'PRIVATE', defaultBranchRef: { name: 'main' }, b0: { nodes: pulls }, ...more })
const viewer = (...nodes) => ({ pullRequests: { nodes } })
const only = async (answer) => (await fakeGitHub(answer), (await askPulls([{ slug: 'example/api', branches: ['feature'] }])))

test('says what GitHub knows about a pull request', async () => {
  const { repos, problem, missing } = await only({ data: { viewer: viewer(), r0: repo([PULL]) } })
  assert.deepEqual([problem, missing], [null, []])
  const { pulls: [found], ...about } = repos.get('example/api')
  assert.deepEqual(about, { name: 'example/api', visibility: 'private', mainBranch: 'main' })
  assert.deepEqual(found, {
    number: 7, title: 'Rename the seller', url: 'https://github.com/example/api/pull/7', body: 'Text', state: 'open', checks: { state: 'passed', failed: [], total: 1 },
    review: 'approved', hasConflicts: false, canMerge: 'yes', into: 'main', baseHead: 'b1', branch: 'feature', head: 'h1', from: 'example/api', added: 3, removed: 1, files: 2,
    endedAt: null, updatedAt: Date.parse('2026-01-02T03:04:05Z')
  })
})

test("nothing that GitHub doesn't say for sure looks like a green light", async () => {
  const state = async (more) => (await only({ data: { viewer: viewer(), r0: repo([{ ...PULL, ...more }]) } })).repos.get('example/api').pulls[0]
  assert.equal((await state({ statusCheckRollup: null })).checks.state, 'none')
  // Right after a push there are no checks yet, which isn't the same.
  const updatedAt = new Date().toISOString()
  assert.equal((await state({ statusCheckRollup: null, updatedAt })).checks.state, 'waiting')
  assert.equal((await state({ statusCheckRollup: null, updatedAt, state: 'MERGED' })).checks.state, 'none')
  assert.equal((await state({ statusCheckRollup: { state: 'SOMETHING_NEW', contexts: { totalCount: 0, nodes: [] } } })).checks.state, 'unknown')
  assert.equal((await state({ mergeStateStatus: 'UNKNOWN' })).canMerge, 'unknown')
  assert.equal((await state({ mergeStateStatus: 'SOMETHING_NEW' })).canMerge, 'unknown')
  assert.equal((await state({ reviewDecision: null })).review, 'none')
  assert.equal((await state({ isDraft: true })).state, 'draft')
  const failed = await state({ statusCheckRollup: { state: 'FAILURE', contexts: { totalCount: 2, nodes: [
    { __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'FAILURE', detailsUrl: 'https://x/1' },
    { __typename: 'StatusContext', context: 'lint', state: 'SUCCESS', targetUrl: 'https://x/2' }
  ] } } })
  assert.deepEqual(failed.checks, { state: 'failed', failed: [{ name: 'test', url: 'https://x/1' }], total: 2 })
})

test('names from a repository never get into the question itself', async () => {
  const asked = await fakeGitHub({ data: { viewer: viewer() } })
  const strange = 'x") { nodes { id } } } } mutation { evil'
  await askPulls([{ slug: 'example/api', branches: [strange] }])
  const [{ query, variables }] = asked()
  assert.doesNotMatch(query, /evil/)
  assert.deepEqual(Object.values(variables), ['example', 'api', strange])
})

test('keeps what GitHub did answer when it could not find everything', async () => {
  await fakeGitHub({ data: { viewer: viewer(), r0: repo([PULL]), r1: null }, errors: [{ type: 'NOT_FOUND', message: 'Could not resolve' }] }, { fails: true })
  const { repos, missing, problem } = await askPulls([{ slug: 'example/api', branches: ['feature'] }, { slug: 'example/gone', branches: [] }])
  assert.deepEqual([[...repos.keys()], missing, problem], [['example/api'], ['example/gone'], null])
})

test("what this account isn't allowed to see is a gap, and never good news", async () => {
  const says = { data: { viewer: viewer(null, { number: 9, repository: { nameWithOwner: 'example/api' } }), r0: repo([null, { ...PULL, statusCheckRollup: null }]) }, errors: [{ type: 'FORBIDDEN', message: 'Resource not accessible by personal access token' }] }
  await fakeGitHub(says, { then: { data: { r0: { p0: null } } }, fails: true })
  const { repos, problem } = await askPulls([{ slug: 'example/api', branches: ['feature'] }])
  assert.deepEqual(repos.get('example/api').pulls.map(({ number, checks }) => [number, checks.state]), [[7, 'unknown']])
  assert.equal(problem, "GitHub couldn't answer everything: Resource not accessible by personal access token")
})

test("adds the person's other open pull requests, without a branch here", async () => {
  const asked = await fakeGitHub(
    { data: { viewer: viewer({ number: 7, repository: { nameWithOwner: 'example/api' } }, { number: 9, repository: { nameWithOwner: 'example/api' } }, { number: 1, repository: { nameWithOwner: 'example/other' } }), r0: repo([PULL]) } },
    { then: { data: { r0: { p0: { ...PULL, number: 9, headRefName: 'from-the-laptop' } } } } }
  )
  const { repos } = await askPulls([{ slug: 'example/api', branches: ['feature'] }])
  assert.deepEqual(repos.get('example/api').pulls.map(({ number, branch }) => [number, branch]), [[7, 'feature'], [9, 'from-the-laptop']])
  assert.equal(asked().length, 2)
})

test('says in plain words why there is no answer', async () => {
  const problem = async (says) => (await fakeGitHub(says, { fails: true }), (await askPulls([{ slug: 'example/api', branches: ['feature'] }])).problem)
  assert.match(await problem('To get started with GitHub CLI, please run:  gh auth login'), /isn't signed in/)
  assert.match(await problem('error connecting to api.github.com'), /Couldn't reach GitHub. error connecting/)
  process.env.GH_PATH = 'gh-that-is-not-there'
  assert.match((await askPulls([{ slug: 'example/api', branches: [] }])).problem, /isn't installed/)
})
