import assert from 'node:assert/strict'
import test from 'node:test'
import { groupWork } from '../src/changes.mjs'
import { approvalOf, findChange, listed, looseText, nextOf, notesOf, purposeOf, reasonOf, titleOf, viewOf } from '../src/view.mjs'
import { pull } from './helpers.mjs'
import { described, original, piece, project, run, SHOP, TASK, task, withEarlierFile } from './pieces.mjs'

/** One change with these parts: what each repository has, and what it waits for. With null, its branch is nowhere. */
function changeOf(parts, more = {}) {
  const pieces = Object.entries(parts).filter(([, part]) => part).map(([repo, { after: _, ...piece_ }]) => piece(repo, 'rename', { place: original, notInPull: 0, onlyInPull: 0, ...piece_ }))
  const repositories = Object.entries(parts).map(([name, part]) => ({ name, branch: 'rename', what: '', after: part?.after ?? [] }))
  return groupWork({ pieces, project, descriptions: [described({ repositories })], ...more }).changes[0]
}
const next = (parts, more) => {
  const { tone, title, text } = nextOf(changeOf(parts, more))
  return [tone, title, text]
}
const open = (number, more = {}) => ({ pull: pull({ number, ...more }) })

test('says the one thing to do next, from the first commit to the last merge', () => {
  assert.deepEqual(next({ api: { uncommitted: 2 }, web: {} }), ['warning', "Commit what's left in api", "2 files aren't in a commit yet."])
  assert.deepEqual(next({ api: {}, web: {} }), ['neutral', 'Open 2 pull requests', 'For api and web. Do it in Source Control, or ask the agent.'])
  assert.deepEqual(next({ api: open(1), web: {} }), ['neutral', 'Open a pull request for web', 'Do it in Source Control, or ask the agent.'])
  assert.deepEqual(next({ api: { ...open(1), notInPull: 1 }, web: open(2) }), ['warning', 'Push api', "1 commit isn't in the pull request yet."])
  const failed = open(1, { checks: { state: 'failed', failed: [{ name: 'test' }, { name: 'lint' }] } })
  assert.deepEqual(next({ api: failed, web: open(2) }), ['danger', 'Checks failed in api #1', 'test and lint.'])
  assert.deepEqual(next({ api: open(1), web: open(2) }), ['success', 'api #1 and web #2 are ready to merge', 'Nobody said which one goes first.'])
  assert.deepEqual(next({ api: open(1), web: { ...open(2), after: ['api'] } }), ['success', 'Merge api #1 first', 'web waits for it.'])
  assert.deepEqual(next({ api: open(1, { state: 'merged' }), web: { ...open(2), after: ['api'] } }), ['success', 'Merge web #2 now', "It's the last step."])
  assert.deepEqual(next({ api: open(1, { state: 'merged' }), web: open(2, { state: 'merged' }) }), ['success', 'Merged', 'In every repository.'])
})

test('a repository that waits for another one is allowed to have failing checks', () => {
  const waiting = { ...open(2, { checks: { state: 'failed', failed: [] } }), after: ['api'] }
  assert.deepEqual(next({ api: open(1), web: waiting }).slice(0, 2), ['success', 'Merge api #1 first'])
  assert.deepEqual(next({ api: open(1, { state: 'merged' }), web: waiting }).slice(0, 2), ['danger', 'Checks failed in web #2'])
})

test('never calls something ready when nobody knows', () => {
  assert.equal(next({ api: { github: 'unknown' } })[1], 'No word from GitHub about api')
  assert.equal(next({ api: { github: 'elsewhere' } })[1], "api isn't on GitHub")
  assert.deepEqual(next({ api: { github: 'elsewhere' }, web: { github: 'elsewhere' } }), ['neutral', "api and web aren't on GitHub", 'Look for their pull requests where they are.'])
  assert.equal(next({ api: { github: 'local' } })[1], 'api has no remote')
  assert.equal(next({ api: open(1, { canMerge: 'unknown' }) })[1], 'GitHub is still looking at api #1')
  assert.equal(next({ api: open(1, { canMerge: 'no' }) })[1], "GitHub won't merge api #1 yet")
  assert.equal(next({ api: open(1, { checks: { state: 'unknown', failed: [] } }) })[1], 'No word from GitHub about the checks in api #1')
  const justPushed = { api: open(1, { checks: { state: 'waiting', failed: [] } }) }
  assert.equal(next(justPushed)[1], 'GitHub is still looking at api #1')
  assert.deepEqual(notesOf(changeOf(justPushed).parts[0], []).map(({ text }) => text), ['No checks yet'])
  assert.equal(next({ api: { ...open(1), notInPull: null, onlyInPull: null } })[1], 'Fetch api')
  // Once its commits are on this computer, that's not enough anymore.
  assert.equal(next({ api: { ...open(1), onlyInPull: 2 } })[1], 'Pull api')
  const elsewhere = { ...open(1), into: 'release', isIntoHere: false }
  assert.deepEqual(next({ api: elsewhere }), ['neutral', 'Fetch api', "Its pull request goes into release. The newest commits there aren't on this computer yet."])
  assert.deepEqual(next({ api: elsewhere, web: elsewhere }), ['neutral', 'Fetch api and web', "Their pull requests go into release. The newest commits there aren't on this computer yet."])
  const mixed = { ...open(1), isIntoHere: false, isMixed: true }
  assert.deepEqual(next({ api: mixed }), ['neutral', 'Look at api #1 on GitHub', "It and main have parts of each other, so what's new can look different there. Merging the newest main into it makes that clear."])
})

test('warns when something was merged before what it needs', () => {
  const web = { ...open(2, { state: 'merged' }), after: ['api', 'docs'] }
  assert.deepEqual(next({ api: open(1), docs: open(3, { state: 'merged' }), web }), ['warning', 'web was merged too soon', "It needs api, which isn't in yet."])
  assert.equal(next({ api: open(1), docs: open(3), web })[2], "It needs api and docs, which aren't in yet.")
  // Git can see that web is in main. Whether the other one is, only GitHub knows.
  const landed = { isEmpty: true, commits: [], hasLanded: true, after: ['api'] }
  assert.equal(next({ api: { github: 'asking' }, web: landed })[1], 'Asking GitHub about api')
  assert.equal(next({ api: open(1, { isOld: true }), web: landed })[1], 'No word from GitHub about api #1')
  // This one was in on time, and there's more to do since.
  assert.equal(next({ api: { ...open(1, { state: 'merged' }), notInPull: 1 }, web: { ...web, after: ['api'] } })[1], 'Open a pull request for api')
})

test('something that others wait for was closed', () => {
  const closed = open(1, { state: 'closed' })
  assert.deepEqual(next({ api: closed, web: { ...open(2), after: ['api'] } }), ['warning', 'api #1 was closed', 'web needs it. Open it again, or ask the agent to describe web without it.'])
  assert.deepEqual(next({ api: closed, web: { ...open(2), after: ['api'] }, docs: { ...open(3), after: ['api', 'web'] } })[2], 'web and docs need it. Open it again, or ask the agent to describe web and docs without it.')
  // Nobody needs it anymore.
  assert.deepEqual(next({ api: closed, web: open(2) }).slice(0, 2), ['success', 'web #2 is ready to merge'])
})

test("says what nobody finds anymore, when the rest can't do without it", () => {
  const ask = "If it has another name now, or nobody needs it anymore, ask the agent to describe the change again."
  const web = { ...open(2), after: ['api'] }
  assert.deepEqual(next({ api: null, web }), ['warning', "Can't find rename in api anymore", `web needs it. ${ask}`])
  // Without an order, any of them can need it. With one, somebody said which ones do.
  assert.deepEqual(next({ api: null, web: open(2) }), ['warning', "Can't find rename in api anymore", `It's part of this change. ${ask}`])
  assert.deepEqual(next({ api: open(1), docs: null, web }), ['success', 'Merge api #1 first', 'web waits for it.'])
  // It can also be on GitHub, for all that anybody knows.
  assert.deepEqual(next({ api: null, web }, { gitHubAbout: () => 'unknown' }).slice(0, 2), ['neutral', 'No word from GitHub about api'])
})

test("the end of a change says what became of everything, or that nobody knows", () => {
  const [merged, closed] = ['merged', 'closed'].map((state) => open(1, { state }))
  assert.deepEqual(next({ api: merged, docs: null }), ['neutral', 'Merged', 'In api. Nobody knows what became of docs.'])
  assert.deepEqual(next({ api: merged, docs: null, web: closed }), ['neutral', 'Finished', 'Merged in api. Closed in web. Nobody knows what became of docs.'])
  assert.deepEqual(next({ docs: null, web: closed }), ['neutral', 'Closed', "It wasn't merged. Nobody knows what became of docs."])
  assert.deepEqual(next({ api: merged, web: closed }), ['neutral', 'Finished', 'Merged in api. Closed in web.'])
})

test('says which ones the others wait for', () => {
  const parts = { api: open(1), docs: open(2), web: { ...open(3), after: ['api'] } }
  assert.deepEqual(next(parts), ['success', 'Merge api #1 and docs #2 first', 'web waits for api.'])
  assert.deepEqual(next({ ...parts, web: { ...open(3), after: ['api', 'docs'] } })[2], 'web waits for them.')
})

test('an answer from before is no reason to merge', () => {
  const old = open(1, { isOld: true })
  assert.deepEqual(next({ api: old }), ['neutral', 'No word from GitHub about api #1', 'It was ready to merge when it last answered. That can have changed.'])
  assert.equal(next({ api: open(1, { isOld: true, checks: { state: 'failed', failed: [] } }) })[1], 'Checks failed in api #1')
  assert.equal(next({ api: open(1, { isOld: true, state: 'merged' }) })[1], 'Merged')
})

test('says where a review is, until nobody works on it anymore', () => {
  const running = (more) => ({ runs: [run({ status: 'running', folder: SHOP, rounds: [], ...more })] })
  const round = (result) => ({ rounds: [{ number: 2, result, commits: [{ repo: 'api', id: 'h', branch: 'rename' }] }] })
  assert.deepEqual(next({ api: {} }, running(round(null))), ['accent', 'In review, round 2 of 3', 'Codex has the word.'])
  assert.deepEqual(next({ api: {} }, running(round('blocked'))), ['accent', 'Review round 2 of 3 is over', 'Codex found something. Claude is next.'])
  assert.deepEqual(next({ api: {} }, running({ ...round('blocked'), status: 'needs-human' })), ['warning', "The agents didn't agree", "They stopped after 1 round. The lead's tab has both sides, and you decide."])
  // Also before there's anything to see.
  const quiet = piece('api', 'login', { place: task(), isEmpty: true, files: [], commits: [] })
  const inTask = (runs) => nextOf(groupWork({ pieces: [quiet], runs, project: { ...project, here: TASK, isTask: true } }).changes[0]).title
  assert.deepEqual([inTask([run({ status: 'running', folder: TASK, rounds: [] })]), inTask([])], ['Claude is on it', 'Nothing changed yet'])
  // Somebody closed its chats days ago.
  assert.equal(next({ api: {} }, running({ ...round(null), updatedAt: Date.now() - 24 * 60 * 60_000 }))[1], 'Open a pull request for api')
})

test('a disagreement comes first, until somebody decided', () => {
  const stopped = { runs: [run({ status: 'needs-human', rounds: [{ number: 3, result: 'blocked', commits: [{ repo: 'api', id: 'h', branch: 'rename' }] }] })] }
  const both = (api) => {
    const change = changeOf({ api }, stopped)
    return [nextOf(change).title, approvalOf(change)?.title]
  }
  assert.deepEqual(both({}), ["The agents didn't agree", undefined])
  assert.deepEqual(both(open(1, { state: 'draft', head: 'h' })), ["The agents didn't agree", undefined])
  // Somebody took it as it is, or went on with it.
  assert.deepEqual(both(open(1, { head: 'h' })), ['api #1 is ready to merge', "The agents didn't agree"])
  assert.deepEqual(both({ head: 'later' }), ['Open a pull request for api', "The agents didn't agree"])
})

test('an approval says what it is still worth', () => {
  const approval = (parts, base = 'b') => {
    const { tone, title, text } = approvalOf(changeOf(parts, { runs: [run({ rounds: [{ number: 1, result: 'approved', commits: [{ repo: 'api', id: 'h', branch: 'rename', base }] }] })] }))
    return [tone, title, text]
  }
  assert.deepEqual(approval({ api: {} }), ['success', 'Approved by Codex', 'Exactly as it is now.'])
  assert.deepEqual(approval({ api: {}, web: {} }), ['neutral', 'Approved by Codex', "web isn't part of it."])
  assert.deepEqual(approval({ api: { head: 'later' }, web: {} }), ['warning', 'Changed after the approval', "Codex approved an older version of api. web isn't part of it."])
  // It's about the newest commit, and that one still has to get there.
  assert.deepEqual(approval({ api: { ...open(1, { head: 'older' }), notInPull: 1 } }), ['neutral', 'Approved by Codex', "The pull request of api doesn't have all of it yet."])
  assert.deepEqual(approval({ api: open(1, { head: 'h', isOld: true }) }), ['neutral', 'Approved by Codex', 'api can have more than that.'])
  // Nobody wrote down what they compared it with.
  assert.deepEqual(approval({ api: {} }, null), ['neutral', 'Approved by Codex', 'api can have more than that.'])
  assert.equal(approvalOf(changeOf({ api: {} })), null)
})

test('a green light is only for what the reviewers saw, when there were any', () => {
  const reviewed = (more) => ({ runs: [run({ rounds: [{ number: 1, result: 'approved', commits: [{ repo: 'api', id: 'h', branch: 'rename', base: 'b' }] }], ...more })] })
  const next = (parts, more) => {
    const { tone, title } = nextOf(changeOf(parts, more))
    return [tone, title]
  }
  assert.deepEqual(next({ api: open(1, { head: 'h' }) }, reviewed()), ['success', 'api #1 is ready to merge'])
  assert.deepEqual(next({ api: { ...open(1, { head: 'later' }), head: 'later' } }), ['success', 'api #1 is ready to merge'])
  assert.deepEqual(next({ api: { ...open(1, { head: 'later' }), head: 'later' } }, reviewed()), ['neutral', 'api #1 is ready to merge'])
  assert.deepEqual(next({ api: open(1, { head: 'h' }), web: { ...open(2), after: ['api'] } }, reviewed()), ['neutral', 'Merge api #1 first'])
  assert.deepEqual(next({ api: open(1, { head: 'h' }) }, reviewed({ status: 'needs-human' })), ['neutral', 'api #1 is ready to merge'])
})

test("approved work that's gone never looks approved", () => {
  const commits = ['api', 'web'].map((repo) => ({ repo, id: 'h', branch: 'rename', base: 'b' }))
  const change = (parts) => changeOf(parts, { runs: [run({ rounds: [{ number: 1, result: 'approved', commits }] })] })
  const gone = change({ api: open(1, { head: 'h' }), web: null })
  assert.equal(approvalOf(gone).text, "What Codex approved in web isn't here anymore.")
  assert.deepEqual([nextOf(gone).title, nextOf(gone).text], ["Can't find the approved work in web anymore", 'Somebody deleted it or wrote it again.'])
  assert.deepEqual(notesOf(gone.parts[1], gone.parts).map(({ text }) => text), ["The approved work isn't here anymore"])
  assert.equal(approvalOf(change({ api: { head: 'later' }, web: null })).text, "Codex approved an older version of api. What Codex approved in web isn't here anymore.")
})

test('puts the most urgent thing about a repository first', () => {
  const inRun = { runs: [run({ status: 'running', rounds: [{ number: 1, result: null, commits: ['api', 'web'].map((repo) => ({ repo, id: 'h', branch: 'rename' })) }] })] }
  const { parts } = changeOf({ api: { ...open(1, { hasConflicts: true, review: 'required' }), uncommitted: 3, ...withEarlierFile('login-1a2b'), notInPull: 2 }, web: { after: ['api'], pushed: { head: 'x' }, notPushed: 1 } }, inRun)
  assert.deepEqual(notesOf(parts[0], parts).map(({ text }) => text), ['2 files not committed', '1 file from before the task left out', '2 commits not in the pull request', 'Conflicts with main', 'Checks passed', 'Needs a review'])
  assert.deepEqual(notesOf(parts[1], parts).map(({ text }) => text), ['1 commit not pushed', 'Waits for api'])
})

test("says what's only on GitHub, or on the remote", () => {
  const notes = (part) => notesOf(changeOf({ api: part }).parts[0], []).map(({ text }) => text)
  assert.deepEqual(notes({ ...open(1, { files: 12, added: 1200, removed: 3 }), isAway: true, files: [], commits: [] }), ['12 files on GitHub, +1,200 −3', 'Checks passed'])
  assert.deepEqual(notes({ ...open(1), otherPulls: [pull({ number: 4, into: 'release' })] }), ['#4 into release is open too', 'Checks passed'])
  assert.deepEqual(notes({ pushed: { remote: 'origin', head: 'x' }, notPushed: 0, notHere: 2 }), ['2 commits only on origin'])
})

test('a long list of commits is only cut in the list', () => {
  const { parts: [part] } = changeOf({ api: { otherCommits: Array(1299).fill('x') } })
  assert.equal(looseText({ ...part, branch: 'develop' }), '1,300 commits on develop')
  // The first one says what it's for, and it isn't in the list.
  assert.deepEqual([purposeOf(part, ''), purposeOf({ ...part, otherCommits: [] }, '')], ['', 'Do it'])
})

test('says why these are one change, and when that is a guess', () => {
  const because = (...hows) => reasonOf({ by: 'Claude', parts: hows.map((how, index) => ({ how, repo: ['api', 'docs', 'web'][index] })) })
  assert.equal(because('described', 'described'), 'Claude described them as one change.')
  assert.equal(because('run', 'run'), "They're from the same task of Adversarial Collab.")
  assert.equal(because('since', 'since'), 'They changed in this folder since the task started, so this is a guess.')
  assert.equal(because('described', 'since', 'since'), "Claude described api as one change. docs and web changed in the same folder since the task started, so that's a guess.")
  assert.equal(because('since'), '')
})

test('shows the way through the repositories, and which ones can go together', () => {
  const wayOf = (parts) => viewOf({ ...foundWith([]), changes: [changeOf(parts)] }).changes[0].way
  assert.equal(wayOf({ shared: {}, api: { after: ['shared'] }, docs: { after: ['api'] }, web: { after: ['api'] } }), 'shared → api → docs, web')
  assert.equal(wayOf({ web: {}, api: {} }), 'api, web')
})

test('uses the best name that anybody gave the work', () => {
  const inTask = (more) => groupWork({ pieces: [piece('api', 'login', { place: task(), ...more })], project }).changes[0]
  assert.equal(titleOf(changeOf({ api: {} })), 'Rename the seller')
  assert.equal(titleOf(inTask(), new Map([[TASK, 'Sign in with a passkey']])), 'Sign in with a passkey')
  assert.equal(titleOf(inTask()), 'login')
  const byName = (more) => groupWork({ pieces: [piece('api', 'fix/login', more)], project }).changes[0]
  assert.equal(titleOf(byName({ isAway: true, pull: pull({ title: 'Fix the login' }) })), 'Fix the login')
  assert.equal(titleOf(byName()), 'fix/login')
})

test('writes lists as people do', () => {
  assert.deepEqual([[], ['a'], ['a', 'b'], ['a', 'b', 'c'], ['a', 'b', 'c', 'd', 'e']].map((names) => listed(names)), ['', 'a', 'a and b', 'a, b and c', 'a, b, c and 2 more'])
})

const foundWith = (pieces, more = {}) => ({ project, ...groupWork({ pieces, project, ...more }), older: [], problems: [], github: { at: 1, problem: null, missing: [], isUsed: true }, visibility: new Map(), at: 1 })

test('the list starts with what is here, and says which repositories nobody touched', () => {
  const here = { ...project, here: TASK, isTask: true }
  const pieces = [piece('web', 'other', { changedAt: 50 }), piece('api', 'login', { place: task(), changedAt: 10 }), piece('docs', 'main', { place: original, uncommitted: 2, commits: [] }), piece('api', 'done', { isAway: true, pull: pull({ state: 'merged' }), isEmpty: true, notInPull: 0 })]
  const found = { ...foundWith(pieces), project: here, ...groupWork({ pieces, project: here }) }
  const view = viewOf(found)
  assert.deepEqual(view.changes.map(({ title, isHere }) => [title, isHere]), [['login', true], ['other', false]])
  assert.deepEqual(view.finished.map(({ repos }) => repos), [['api']])
  assert.deepEqual(view.loose.map(({ repo, text }) => [repo, text]), [['docs', '2 files on main']])
  assert.deepEqual(view.quiet, ['shared'])
})

test('an open change stays open when an agent gives it a name', () => {
  const pieces = [piece('api', 'login', { place: task() }), piece('web', 'login', { place: task() })]
  const before = viewOf(foundWith(pieces), { open: { id: 'task:login', parts: [] } }).detail
  const after = foundWith(pieces, { descriptions: [described({ task: 'task:login', repositories: [{ name: 'api', branch: 'login', what: 'Adds it', after: [] }] })] })
  assert.equal(findChange(after, { id: before.id, parts: before.parts.map(({ id }) => id) }).id, 'described:rename-1a2b')
  assert.equal(findChange(after, { id: 'task:other', parts: ['nothing'] }), null)
})
