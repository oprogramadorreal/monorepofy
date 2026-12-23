import assert from 'node:assert/strict'
import test from 'node:test'
import { askPulls, gitHubRepo, hostInSsh, learnHosts } from '../src/github.mjs'
import { fakeGitHub } from './helpers.mjs'

test('finds the repository in every kind of address', () => {
  const same = [
    'https://github.com/example/api.git', 'https://github.com/example/api', 'https://github.com/example/api/', 'http://www.github.com/example/api',
    'https://user:token@github.com/example/api.git', 'git@github.com:example/api.git', 'ssh://git@github.com/example/api.git', 'ssh://git@ssh.github.com:443/example/api.git',
    'git://github.com/example/api.git', 'git+ssh://git@GitHub.com/example/api.git', 'git@GitHub.com:/example/api.git', 'github.com:example/api'
  ]
  for (const url of same) assert.equal(gitHubRepo(url), 'example/api', url)
  const others = [
    'https://gitlab.com/example/api.git', 'https://notgithub.com/example/api', 'https://notgithub/example/api.git', 'https://github.com.example.com/example/api', 'https://github.com-corp.example/example/api.git',
    'https://github.com@example.com/example/api', 'https://example.com/github.com/example/api', 'git@example.com:github.com/example/api', 'helper::https://github.com/example/api', 'git@github-work:example/api.git', 'git@github.com-work:example/api.git',
    '../api', '/code/github.com:example/api', 'C:\\code\\api', 'C:/code/api', '/code/api', 'file:///github.com/example/api', 'https://github.com/example', ''
  ]
  for (const url of others) assert.equal(gitHubRepo(url), null, url)
})

test("only the person's SSH settings can say that another name is GitHub", async () => {
  const asked = []
  const settings = { 'github-work': 'github.com', 'github.com-work': 'ssh.github.com', 'github.com-corp.example': 'github.com-corp.example', broken: null }
  const learn = (...urls) => learnHosts(urls, async (name) => (asked.push(name), settings[name] ?? null))
  await learn('git@github-work:example/api.git', 'ssh://git@github.com-work/example/web.git', 'git@github.com-corp.example:example/api.git', 'git@broken:example/api.git', 'git@github.com:example/api.git', 'https://github-https/example/api.git', '/code/api')
  assert.deepEqual([gitHubRepo('git@github-work:example/api.git'), gitHubRepo('ssh://git@github.com-work/example/web.git')], ['example/api', 'example/web'])
  // SSH has no say in these.
  for (const url of ['https://github-work/example/api.git', 'git@github.com-corp.example:example/api.git', 'git@broken:example/api.git']) assert.equal(gitHubRepo(url), null, url)
  // Each name is one question, and only once.
  await learn('git@github-work:example/docs.git', 'git@broken:example/docs.git')
  assert.deepEqual(asked, ['github-work', 'github.com-work', 'github.com-corp.example', 'broken'])
})

test("asks SSH itself about a name, and never hands it something else", async () => {
  assert.equal(await hostInSsh('monorepofy.example.com'), 'monorepofy.example.com')
  for (const name of ['-oProxyCommand=x', 'a b', '']) assert.equal(await hostInSsh(name), null, name)
})

const PULL = {
  number: 7, title: 'Rename the seller', url: 'https://github.com/example/api/pull/7', state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE',
  mergeStateStatus: 'CLEAN', reviewDecision: 'APPROVED', viewerDidAuthor: true, baseRefName: 'main', baseRefOid: 'b1', baseRef: { target: { oid: 'b2' } }, headRefName: 'feature', headRefOid: 'h1',
  headRepository: { nameWithOwner: 'example/api' }, additions: 3, deletions: 1, changedFiles: 2, commits: { totalCount: 4 }, mergedAt: null, closedAt: null, updatedAt: '2026-01-02T03:04:05Z',
  statusCheckRollup: { state: 'SUCCESS', contexts: { nodes: [{ __typename: 'CheckRun', name: 'test', conclusion: 'SUCCESS' }] } }
}
const repo = (pulls, more = {}) => ({ nameWithOwner: 'example/api', visibility: 'PRIVATE', b0: { nodes: pulls }, ...more })
const viewer = (...nodes) => ({ pullRequests: { nodes } })
const only = async (answer) => (await fakeGitHub(answer), (await askPulls([{ slug: 'example/api', branches: ['feature'] }])))

test('says what GitHub knows about a pull request', async () => {
  const { repos, problem, missing } = await only({ data: { viewer: viewer(), r0: repo([PULL]) } })
  assert.deepEqual([problem, missing], [null, []])
  const { pulls: [found], ...about } = repos.get('example/api')
  assert.deepEqual(about, { name: 'example/api', visibility: 'private' })
  assert.deepEqual(found, {
    number: 7, title: 'Rename the seller', url: 'https://github.com/example/api/pull/7', state: 'open', checks: { state: 'passed', failed: [] },
    review: 'approved', hasConflicts: false, canMerge: 'yes', into: 'main', baseHead: 'b2', branch: 'feature', head: 'h1', from: 'example/api', isOwn: true, commits: 4, added: 3, removed: 1, files: 2,
    endedAt: null, updatedAt: Date.parse('2026-01-02T03:04:05Z')
  })
})

test('a pull request starts where the other branch is now, and once it ended, where that was', async () => {
  const start = async (more) => (await only({ data: { viewer: viewer(), r0: repo([{ ...PULL, ...more }]) } })).repos.get('example/api').pulls[0].baseHead
  assert.deepEqual([await start({}), await start({ state: 'MERGED' }), await start({ state: 'CLOSED' }), await start({ baseRef: null })], ['b2', 'b1', 'b1', 'b1'])
})

test("nothing that GitHub doesn't say for sure looks like a green light", async () => {
  const state = async (more) => (await only({ data: { viewer: viewer(), r0: repo([{ ...PULL, ...more }]) } })).repos.get('example/api').pulls[0]
  assert.equal((await state({ statusCheckRollup: null })).checks.state, 'none')
  // Right after a push there are no checks yet, which isn't the same.
  const updatedAt = new Date().toISOString()
  assert.equal((await state({ statusCheckRollup: null, updatedAt })).checks.state, 'waiting')
  assert.equal((await state({ statusCheckRollup: null, updatedAt, state: 'MERGED' })).checks.state, 'none')
  assert.equal((await state({ statusCheckRollup: { state: 'SOMETHING_NEW', contexts: { nodes: [] } } })).checks.state, 'unknown')
  assert.equal((await state({ mergeStateStatus: 'UNKNOWN' })).canMerge, 'unknown')
  assert.equal((await state({ mergeStateStatus: 'SOMETHING_NEW' })).canMerge, 'unknown')
  assert.equal((await state({ reviewDecision: null })).review, 'none')
  assert.equal((await state({ isDraft: true })).state, 'draft')
  const failed = await state({ statusCheckRollup: { state: 'FAILURE', contexts: { nodes: [
    { __typename: 'CheckRun', name: 'test', conclusion: 'FAILURE' },
    { __typename: 'CheckRun', name: 'build', conclusion: null },
    { __typename: 'StatusContext', context: 'lint', state: 'SUCCESS' },
    { __typename: 'StatusContext', context: 'deploy', state: 'ERROR' }
  ] } } })
  assert.deepEqual(failed.checks, { state: 'failed', failed: [{ name: 'test' }, { name: 'deploy' }] })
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

test("always asks github.com, also when somebody's command line usually asks another server", async () => {
  const asked = await fakeGitHub({ data: { viewer: viewer(), r0: repo([]) } })
  await askPulls([{ slug: 'example/api', branches: ['feature'] }])
  const [{ args }] = asked()
  assert.equal(args[args.indexOf('--hostname') + 1], 'github.com')
})

test('says in plain words why there is no answer', async () => {
  const problem = async (says) => (await fakeGitHub(says, { fails: true }), (await askPulls([{ slug: 'example/api', branches: ['feature'] }])).problem)
  assert.match(await problem('To get started with GitHub CLI, please run:  gh auth login'), /isn't signed in/)
  assert.match(await problem('error connecting to api.github.com'), /Couldn't reach GitHub. error connecting/)
  process.env.GH_PATH = 'gh-that-is-not-there'
  assert.match((await askPulls([{ slug: 'example/api', branches: [] }])).problem, /isn't installed/)
})
