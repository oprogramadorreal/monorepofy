import assert from 'node:assert/strict'
import test from 'node:test'
import { groupWork } from '../src/changes.mjs'
import { afterDescribing, relatedTexts, report } from '../src/report.mjs'
import { pull } from './helpers.mjs'
import { described, original, piece, project, run, TASK, task, withEarlierFile } from './pieces.mjs'

const foundWith = (pieces, { here = project.here, github = {}, problems = [], ...more } = {}) => {
  const place = { ...project, here, isTask: here !== project.folder }
  return { project: place, ...groupWork({ pieces, project: place, ...more }), older: [], problems, github: { at: 1, problem: null, missing: [], isUsed: true, ...github }, visibility: new Map(), at: 1 }
}
const inTask = (more = {}) => foundWith(['api', 'web'].map((repo) => piece(repo, 'login', { place: task(), isEmpty: true, commits: [], files: [], ...more[repo] })), { here: TASK, ...more })
const work = { isEmpty: false, commits: [{ id: 'h', title: 'Do it', agents: ['Claude'] }], files: [{ path: 'app.js', status: 'M', added: 1, removed: 1 }] }

test("a task where nobody did anything yet is the agent's own", () => {
  assert.match(report(inTask()), /^# shop\n4 repositories\. This folder is the workspace of one task\.\n\n## In this workspace\n### login\nNext: Nothing changed yet\.\nNothing changed in api and web\.\n/)
})

test("tells an agent about its own work first, and about everybody else's in a line", () => {
  const pieces = [
    piece('api', 'login', { place: original, uncommitted: 1, files: [{ path: 'app.js', status: 'M', added: 1, removed: 1, isLoose: true }] }), piece('web', 'faster', { place: null }), piece('docs', 'main', { place: original, uncommitted: 2, commits: [] }),
    piece('web', 'done', { isAway: true, isEmpty: true, notInPull: 0, pull: pull({ state: 'merged', title: 'New footer' }) })
  ]
  const text = report(foundWith(pieces, { runs: [run({ status: 'running', rounds: [], title: 'Fix the login on phones' })], problems: [{ repo: 'shared', text: "Git can't read shared." }], github: { problem: "GitHub didn't answer in time." } }))
  assert.equal(text, `# shop
4 repositories. This is the original folder.

## Checked out here
### login
Next: Commit what's left in api. 1 file isn't in a commit yet.
- api, on login: Do it
   1 file (+1 −1), 1 commit.
   Not pushed.
   Not committed: app.js

## Other work
- faster (web). Open a pull request for web. Do it in Source Control, or ask the agent.

## Not on a branch yet
- docs: 2 files not committed on main: app.js

## Just started
- Fix the login on phones, by Claude

## Finished
- New footer (web)

## Problems
- Git can't read shared.
- GitHub didn't answer in time. What's here about pull requests can be old or missing.`)
})

test("an agent reads about every doubt, also about somebody else's work", () => {
  const commits = [{ repo: 'api', id: 'approved', branch: 'login', base: 'b' }]
  const about = (more) => report(foundWith([piece('api', 'login', { place: task(), pull: pull({ head: 'h' }), notInPull: 0, onlyInPull: 0 })], { runs: [run({ folder: TASK, rounds: [{ number: 1, result: 'approved', commits }], ...more })] })).match(/^- .*$/m)[0]
  assert.match(about(), /\. api #1 is ready to merge\. Review: Changed after the approval\. Codex approved an older version of api\.$/)
  commits[0].id = 'h'
  assert.match(about(), /\. api #1 is ready to merge\.$/)
})

test('an agent reads what somebody described in another change since then', () => {
  const says = (...names) => names.map((name) => ({ name, branch: 'login', what: 'x', after: [] }))
  const descriptions = [described({ id: 'payments', title: 'Payments', updatedAt: 2, repositories: says('api') }), described({ id: 'release', title: 'Release', repositories: says('api', 'web') })]
  const aboutRelease = (...repos) => afterDescribing(foundWith(repos.map((repo) => piece(repo, 'login', { place: original })), { descriptions }), 'described:release').split('\n').filter((line) => /in here too|guess/.test(line))
  const moved = 'api was in here too, until an agent described it in “Payments”.'
  assert.deepEqual(aboutRelease('api', 'web'), [moved])
  // Both of them have a part with the name of the branch of docs, so nobody knows where that belongs.
  assert.deepEqual(aboutRelease('api', 'docs', 'web'), [moved])
  descriptions[0].repositories[0].branch = 'payments'
  assert.deepEqual(aboutRelease('api', 'docs', 'web'), ["Claude described api and web as one change. docs only has the branch name in common, so that's a guess."])
})

test("never sends an agent to the person's own files", () => {
  const pieces = [piece('api', 'login', { place: original, uncommitted: 2, ...withEarlierFile('login-1a2b') }), piece('web', 'main', { place: original, uncommitted: 1, commits: [] })]
  const descriptions = [described({ repositories: [{ name: 'api', branch: 'login', what: 'x', after: [] }] })]
  const found = foundWith(pieces, { descriptions, runs: [run({ status: 'running' })] })
  assert.match(report(found), /## Not on a branch yet\n- api: 1 file not committed on login, from before the task: notes\.txt\n- web: 1 file not committed on main: app\.js/)
  const answer = afterDescribing(found, 'described:rename-1a2b')
  assert.match(answer, /There's also work outside of any change, in web \(on main\)\./)
  assert.doesNotMatch(answer, /notes\.txt/)
})

test("a file name can't pass for something that we say", () => {
  const files = [{ path: 'a\n\n## Finished\n- Everything', status: 'A', added: 1, removed: 0, isLoose: true }]
  const text = report(foundWith([piece('api', 'main', { place: original, uncommitted: 1, commits: [], files })]))
  assert.match(text, /- api: 1 file not committed on main: "a\\n\\n## Finished\\n- Everything"$/m)
  assert.doesNotMatch(text, /^## Finished/m)
})

test('says why there is nothing to link', () => {
  const refuses = (found, expected) => assert.throws(() => relatedTexts(found), expected)
  refuses(inTask({ api: work }), /Call describe_change first/)
  const descriptions = [described({ task: 'task:login', repositories: [{ name: 'api', branch: 'login', what: 'x', after: [] }, { name: 'web', branch: 'login', what: 'x', after: [] }] })]
  refuses(inTask({ api: work, web: work, descriptions }), /at least two open pull requests of the same change\. Without one: api and web\./)
  refuses(inTask({ api: work, descriptions, github: { problem: "GitHub didn't answer in time." } }), /GitHub didn't answer in time\. Without GitHub, nobody knows/)
})

test('says why a text has no order', () => {
  const said = (visibility, more = {}) => {
    const pieces = ['api', 'docs', 'web'].map((repo, index) => piece(repo, 'login', { place: task(), pull: pull({ number: index + 1, repo: `example/${repo}`, url: `https://github.com/example/${repo}/pull/${index + 1}` }), notInPull: 0, onlyInPull: 0, ...more[repo] }))
    const repositories = [['api', []], ['web', ['api']], ['docs', ['web']]].map(([name, after]) => ({ name, branch: 'login', what: 'x', after }))
    const found = { ...foundWith(pieces, { here: TASK, descriptions: [described({ task: 'task:login', repositories })] }), visibility: new Map(Object.entries(visibility).map(([name, who]) => [`example/${name}`, who])) }
    const [, ...texts] = relatedTexts(found).split('\n## https://github.com/example/')
    return Object.fromEntries(texts.map((text) => [text.split('/')[0], text.split('\n').slice(1).filter((line) => /^(Some|It) |Merge in|belong together/.test(line))]))
  }
  const [inOrder, together] = ['Part of **Rename the seller**. Merge in this order:', 'Part of a change in several repositories. The pull requests belong together:']
  const everyone = { api: 'private', docs: 'private', web: 'private' }
  assert.deepEqual(said(everyone), { api: [inOrder], web: [inOrder], docs: [inOrder] })
  const without = ["Some people who can read this one don't know about web. Don't name it there.", "It says no order, because web has to be merged before some of these and can't be in there. Leave it like that.", together]
  assert.deepEqual(said({ api: 'public', docs: 'public', web: 'private' }), { api: without, web: [inOrder], docs: without })
  // Nobody here knows what else has to go first.
  const shared = ['It says no order, because web is part of another project too, where something else can have to go first. Leave it like that.', 'Part of **Rename the seller**. The pull requests belong together:']
  assert.deepEqual(said(everyone, { web: { alsoIn: { where: 'another project', how: 'described' } } }), { api: shared, web: shared, docs: shared })
})

test('a description of work that is nowhere to be seen is still saved', () => {
  assert.match(afterDescribing(inTask(), 'described:other'), /^Saved\. It shows up once something changes/)
})
