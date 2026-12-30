import assert from 'node:assert/strict'
import test from 'node:test'
import { askCommits, askPulls, askRequests, gitHubRepo, hostInSsh, learnHosts } from '../src/github.mjs'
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
  headRepository: { nameWithOwner: 'example/api' }, additions: 3, deletions: 1, changedFiles: 2, createdAt: '2026-01-01T03:04:05Z', mergedAt: null, closedAt: null, updatedAt: '2026-01-02T03:04:05Z', mergeCommit: null,
  statusCheckRollup: { state: 'SUCCESS', contexts: { nodes: [{ __typename: 'CheckRun', name: 'test', conclusion: 'SUCCESS' }] } }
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
    number: 7, title: 'Rename the seller', url: 'https://github.com/example/api/pull/7', state: 'open', checks: { state: 'passed', failed: [] },
    review: 'approved', hasConflicts: false, canMerge: 'yes', into: 'main', baseHead: 'b2', branch: 'feature', head: 'h1', from: 'example/api', isOwn: true, added: 3, removed: 1, files: 2,
    createdAt: Date.parse('2026-01-01T03:04:05Z'), endedAt: null, mergedAs: null, updatedAt: Date.parse('2026-01-02T03:04:05Z')
  })
  const { repos: later } = await only({ data: { viewer: viewer(), r0: repo([{ ...PULL, state: 'MERGED', mergedAt: '2026-01-03T03:04:05Z', mergeCommit: { oid: 'm1' } }], { defaultBranchRef: null }) } })
  const { mainBranch, pulls: [{ state, mergedAs, endedAt }] } = later.get('example/api')
  assert.deepEqual([mainBranch, state, mergedAs, endedAt], [null, 'merged', 'm1', Date.parse('2026-01-03T03:04:05Z')])
})

test('a pull request starts where the other branch is now, and once it ended, where that was', async () => {
  const start = async (more) => (await only({ data: { viewer: viewer(), r0: repo([{ ...PULL, ...more }]) } })).repos.get('example/api').pulls[0].baseHead
  assert.deepEqual([await start({}), await start({ state: 'MERGED' }), await start({ state: 'CLOSED' }), await start({ baseRef: null })], ['b2', 'b1', 'b1', 'b1'])
})

test('takes a list of new commits only when all of it is about the right two commits', async () => {
  const asks = { repo: 'example/api', number: 7, state: 'open', head: 'h1', baseHead: 'b2' }
  const compared = (more = {}) => ({ baseTarget: { oid: 'b2' }, headTarget: { oid: 'h1' }, commits: { totalCount: 2, nodes: [{ oid: 'c1' }, { oid: 'h1' }] }, ...more })
  const open = (compare) => ({ pullRequest: { baseRef: { compare } } })
  const says = async (answer, about = {}) => (await fakeGitHub({ data: { a0: answer } }), (await askCommits([{ ...asks, ...about }]))[0])
  assert.deepEqual(await says(open(compared())), ['c1', 'h1'])
  assert.deepEqual(await says(open(compared({ commits: { totalCount: 0, nodes: [] } }))), [])
  // Somebody pushed in the meantime, to one or the other.
  assert.equal(await says(open(compared({ headTarget: { oid: 'h2' } }))), null)
  assert.equal(await says(open(compared({ baseTarget: { oid: 'b3' } }))), null)
  // There are more than it lists, or this account can't see all of them.
  assert.equal(await says(open(compared({ commits: { totalCount: 101, nodes: [{ oid: 'c1' }, { oid: 'h1' }] } }))), null)
  assert.equal(await says(open(compared({ commits: { totalCount: 2, nodes: [null, { oid: 'h1' }] } }))), null)
  for (const nothing of [open(null), { pullRequest: { baseRef: null } }, { pullRequest: null }, null]) assert.equal(await says(nothing), null)
  // What was in it when it ended.
  const ended = (more = {}) => ({ pullRequest: { headRefOid: 'h1', commits: { totalCount: 1, nodes: [{ commit: { oid: 'h1' } }] }, ...more } })
  assert.deepEqual(await says(ended(), { state: 'merged' }), ['h1'])
  assert.equal(await says(ended({ headRefOid: 'h2' }), { state: 'closed' }), null)
})

test('asks for a few lists at a time, and names only travel as values there too', async () => {
  const asked = await fakeGitHub({ data: {} })
  const strange = 'x") { evil'
  const lists = await askCommits(Array.from({ length: 30 }, (_, index) => ({ repo: `example/${strange}`, number: index, state: index % 2 ? 'open' : 'merged', head: `h${index}`, baseHead: 'b' })))
  assert.deepEqual(lists, Array(30).fill(null))
  assert.deepEqual(asked().map(({ query }) => query.match(/pullRequest\(/g).length).sort(), [25, 5])
  for (const { query, variables } of asked()) {
    assert.doesNotMatch(query, /evil/)
    assert.ok(Object.values(variables).includes(strange))
  }
  assert.deepEqual(await askCommits([]), [])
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

const event = (id, who, more = {}) => ({ id, createdAt: '2026-01-05T00:00:00Z', actor: { login: 'ana' }, ...who, ...more })
const waiting = (number, more = {}) => ({
  ...PULL, number, url: `https://github.com/example/api/pull/${number}`, viewerDidAuthor: false, body: 'Text', author: { login: 'ana' }, repository: { nameWithOwner: 'example/api' }, viewerLatestReview: null, timelineItems: { nodes: [] }, ...more
})
const lists = ({ asked = [], assigned = [], team = [], count }) => ({ data: { viewer: { login: 'Marta' }, ...Object.fromEntries(Object.entries({ asked, assigned, team }).map(([kind, nodes]) => [kind, { issueCount: count ?? nodes.length, nodes }])) } })

test('knows what waits for the person, who asked for it, and when', async () => {
  const events = [event('first', { requestedReviewer: { login: 'marta' } }), event('for-ben', { requestedReviewer: { login: 'ben' } }), event('again', { requestedReviewer: { login: 'marta' } }, { actor: { login: 'carl' }, createdAt: '2026-01-06T00:00:00Z' })]
  const asked = await fakeGitHub(lists({ asked: [waiting(7, { timelineItems: { nodes: events } })], team: [waiting(8, { author: null, timelineItems: { nodes: [event('team', { requestedReviewer: null })] } })] }))
  const { login, pulls, more, problem } = await askRequests()
  assert.deepEqual([login, more, problem], ['Marta', 0, null])
  assert.deepEqual(pulls.map(({ repo, number, kind, author, ask }) => [repo, number, kind, author, ask]), [
    ['example/api', 7, 'asked', 'ana', { id: 'again', ids: ['again', 'first'], at: Date.parse('2026-01-06T00:00:00Z'), by: 'carl', isOwn: false }],
    ['example/api', 8, 'team', 'ghost', { id: 'team', ids: ['team'], at: Date.parse('2026-01-05T00:00:00Z'), by: 'ana', isOwn: false }]
  ])
  const [{ query, args }] = asked()
  assert.match(query, /is:open draft:false archived:false user-review-requested:@me[^]*assignee:@me -author:@me[^]*fragment asked[^]*fragment pull/)
  assert.ok(args.includes('github.com'))
})

test('an assignment waits until there is a review of what is in it now', async () => {
  const mine = (oid, state = 'COMMENTED') => ({ viewerLatestReview: { state, commit: { oid } } })
  await fakeGitHub(lists({ asked: [waiting(1, mine('h1'))], assigned: [waiting(1), waiting(2), waiting(3, mine('h1')), waiting(4, mine('older')), waiting(5, mine('h1', 'PENDING'))] }))
  assert.deepEqual((await askRequests()).pulls.map(({ number, kind }) => `${number} ${kind}`), ['1 asked', '2 assigned', '4 assigned', '5 assigned'])
})

test('no answer is never the same as nothing', async () => {
  for (const [says, problem] of [['gh auth login', /isn't signed in/], [{ data: { viewer: { login: 'marta' }, asked: null, assigned: { nodes: [] }, team: { nodes: [] } }, errors: [{ type: 'X', message: 'Too much' }] }, /Too much/]]) {
    await fakeGitHub(says)
    const answer = await askRequests()
    assert.equal(answer.pulls, null)
    assert.match(answer.problem, problem)
  }
  // Something is there that this account isn't allowed to see.
  await fakeGitHub({ ...lists({ asked: [null, {}, waiting(7)], count: 60 }), errors: [{ type: 'FORBIDDEN', message: 'Sign in to example first' }] })
  const { pulls, more, problem } = await askRequests()
  assert.deepEqual([pulls.length, more, /Sign in to example/.test(problem)], [1, 30, true])
})
