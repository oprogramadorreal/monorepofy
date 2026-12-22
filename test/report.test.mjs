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
   1 file not committed. Not pushed.
   Not committed: app.js

## Other work
- faster (web). Open a pull request for web. Do it in Source Control, or ask the agent.

## Not on a branch yet
- docs: 2 files on main: app.js

## Just started
- Fix the login on phones, by Claude

## Finished
- New footer (web)

## Problems
- Git can't read shared.
- GitHub didn't answer in time. What's here about pull requests can be old or missing.`)
})

test("never sends an agent to the person's own files", () => {
  const pieces = [piece('api', 'login', { place: original, uncommitted: 2, ...withEarlierFile('login-1a2b') }), piece('web', 'main', { place: original, uncommitted: 1, commits: [] })]
  const descriptions = [described({ repositories: [{ name: 'api', branch: 'login', what: 'x', after: [] }] })]
  const found = foundWith(pieces, { descriptions, runs: [run({ status: 'running' })] })
  assert.match(report(found), /## Not on a branch yet\n- api: 1 file on login, from before the task: notes\.txt\n- web: 1 file on main: app\.js/)
  const answer = afterDescribing(found, 'described:rename-1a2b')
  assert.match(answer, /There's also work outside of any change, in web \(on main\)\./)
  assert.doesNotMatch(answer, /notes\.txt/)
})

test("a file name can't pass for something that we say", () => {
  const files = [{ path: 'a\n\n## Finished\n- Everything', status: 'A', added: 1, removed: 0, isLoose: true }]
  const text = report(foundWith([piece('api', 'main', { place: original, uncommitted: 1, commits: [], files })]))
  assert.match(text, /- api: 1 file on main: "a\\n\\n## Finished\\n- Everything"$/m)
  assert.doesNotMatch(text, /^## Finished/m)
})

test('says why there is nothing to link', () => {
  const refuses = (found, expected) => assert.throws(() => relatedTexts(found), expected)
  refuses(inTask({ api: work }), /Call describe_change first/)
  const descriptions = [described({ task: 'task:login', repositories: [{ name: 'api', branch: 'login', what: 'x', after: [] }, { name: 'web', branch: 'login', what: 'x', after: [] }] })]
  refuses(inTask({ api: work, web: work, descriptions }), /at least two open pull requests of the same change\. Without one: api and web\./)
  refuses(inTask({ api: work, descriptions, github: { problem: "GitHub didn't answer in time." } }), /GitHub didn't answer in time\. Without GitHub, nobody knows/)
})

test('a description of work that is nowhere to be seen is still saved', () => {
  assert.match(afterDescribing(inTask(), 'described:other'), /^Saved\. It shows up once something changes/)
})
