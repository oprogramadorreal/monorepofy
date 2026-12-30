import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { branchesIn } from '../src/git.mjs'
import { branchRows, jobView, objectionTo, questionFor, repositoriesOf } from '../src/rows.mjs'
import { commit, git, manyRepos, newTask, openSession, orcaProject, pull, push, write } from './helpers.mjs'

/** Every row as one short text, with what it says in the order that it says it. */
const short = ({ rows }) => rows.map(({ repo, branch, commit: at, isHome, notes, pull: its }) => [repo, branch ?? at, isHome ? 'home' : 'away', ...notes.map(({ text }) => text), ...(its ? [`#${its.number} ${its.label}`] : [])].join(' | '))
const lookAt = async (folder, pulls) => {
  const session = openSession(folder, pulls)
  await session.look()
  if (pulls) await session.askGitHub()
  return session.found
}

test('says which branch every repository is on, and what is between that and its remote', async () => {
  const folder = manyRepos('api', 'docs', 'infra', 'lib', 'mobile', 'web')
  const at = (name) => join(folder, name)
  for (const name of ['api', 'docs', 'lib', 'web']) git(at(name), 'branch', '-q', '-u', 'origin/main')
  // Two commits that only the remote has.
  commit(at('api'), { 'a.js': 'x\n' })
  commit(at('api'), { 'b.js': 'x\n' })
  push(at('api'), 'main')
  git(at('api'), 'reset', '-q', '--hard', 'HEAD~2')
  git(at('docs'), 'switch', '-qc', 'stores')
  commit(at('docs'), { 'stores.md': 'x\n' })
  push(at('docs'), 'stores')
  git(at('docs'), 'branch', '-q', '-u', 'origin/stores')
  commit(at('docs'), { 'more.md': 'x\n' })
  write(at('docs'), 'notes.md', 'x\n')
  git(at('infra'), 'remote', 'remove', 'origin')
  git(at('lib'), 'switch', '-q', '--detach')
  const head = git(at('docs'), 'rev-parse', 'origin/stores')
  const found = await lookAt(folder, { 'example/docs': [pull({ number: 7, branch: 'stores', head, repo: 'example/docs', from: 'example/docs' })] })
  const all = repositoriesOf(found)
  assert.deepEqual(short(all), [
    'api | main | home | 2 to pull',
    'docs | stores | away | 1 new file not committed | 1 not pushed | #7 Open',
    `lib | ${git(at('lib'), 'rev-parse', 'HEAD').slice(0, 7)} | away | No branch is checked out`,
    'infra | main | home | No remote',
    "mobile | main | home | Doesn't follow origin/main",
    'web | main | home'
  ])
  assert.deepEqual([all.home, all.isTask, all.away], ['main', false, []])
  const row = (name) => all.rows.find(({ repo }) => repo === name)
  assert.deepEqual([row('docs').work, row('web').work, row('docs').follows], [{ id: found.changes[0].id, title: 'A pull request' }, null, 'origin/stores'])
  assert.deepEqual(['web', 'lib', 'infra', 'mobile'].map((name) => row(name).whyNoPull), ['', 'No branch is checked out.', 'It has no remote.', "Git doesn't know that main belongs to origin/main. To tell it, run git branch -u origin/main in it."])
  assert.deepEqual(['web', 'infra'].map((name) => row(name).whyNoFetch), ['', 'It has no remote.'])
})

test('says when both have something, and what nobody knows', async () => {
  const folder = manyRepos('api', 'docs', 'web')
  const at = (name) => join(folder, name)
  for (const name of ['api', 'docs', 'web']) git(at(name), 'branch', '-q', '-u', 'origin/main')
  commit(at('api'), { 'theirs.js': 'x\n' })
  push(at('api'), 'main')
  git(at('api'), 'reset', '-q', '--hard', 'HEAD~1')
  commit(at('api'), { 'mine.js': 'x\n' })
  // Somebody deleted it there, and this computer heard about that.
  git(at('docs'), 'update-ref', '-d', 'refs/remotes/origin/main')
  // Git can't read this one anymore.
  writeFileSync(join(at('web'), '.git', 'HEAD'), 'nothing\n')
  const all = repositoriesOf(await lookAt(folder))
  assert.deepEqual(short(all).sort(), ['api | main | home | 1 commit here and 1 on origin/main', "docs | main | home | Nobody here knows what's in origin/main", "web |  | away | Git can't read it. Run git status in it to see why."].sort())
  const web = all.rows.find(({ repo }) => repo === 'web')
  assert.deepEqual([web.mark, web.whyNoPull, web.whyNoFetch], ['unreadable', "Git can't read it. Run git status in it to see why.", "Git can't read it. Run git status in it to see why."])
  // The first one can have another name on the remote. The second one is something new that only started there.
  for (const name of ['dev', 'login']) {
    git(at('api'), 'switch', '-qc', name, 'origin/main')
    assert.equal(short(repositoriesOf(await lookAt(folder))).find((row) => row.startsWith('api')), { dev: 'api | dev | away | Follows origin/main', login: 'api | login | away | Not on a remote yet' }[name])
  }
})

test('says what somebody works on in a repository, and not what others do on a branch with that name', () => {
  const part = (more = {}) => ({ repo: 'api', branch: 'main', folder: '/shop/api', isCheckedOut: true, pull: null, ...more })
  const change = (id, parts, isFinished = false) => ({ id, title: id, parts, isFinished })
  const theirs = pull({ number: 9, branch: 'main', repo: 'example/api', from: 'somebody/api' })
  const rowOf = ({ branch = 'main', changes, loose = [] }) => {
    const { rows: [{ work, pull: its }] } = repositoriesOf({ project: { isTask: false, repos: [] }, standings: [standing('api', { branch, fetchedAt: 1 })], changes, notOnABranch: loose })
    return [work, its?.number ?? null]
  }
  const done = change('Done', [part()], true)
  assert.deepEqual(rowOf({ changes: [done], loose: [part({ id: 'mine' })] }), [{ id: 'loose:mine', title: null }, null])
  assert.deepEqual(rowOf({ changes: [done] }), [null, null])
  assert.deepEqual(rowOf({ changes: [change('Theirs', [part({ isCheckedOut: false, pull: theirs })])] }), [null, null])
  // Once it's merged, the branch is still there, and that's good to know.
  const login = part({ branch: 'login', pull: { ...theirs, state: 'merged' } })
  assert.deepEqual(rowOf({ branch: 'login', changes: [change('Login', [login], true)] }), [{ id: 'Login', title: 'Login' }, 9])
  assert.deepEqual(rowOf({ branch: 'login', changes: [change('Login', [login], true), change('More', [part({ branch: 'login' })])] }), [{ id: 'More', title: 'More' }, null])
})

test('only says when it was fetched once that is so for all of them', () => {
  const said = (...times) => {
    const { fetchedAt, unfetched } = repositoriesOf({ project: { isTask: false, repos: [] }, standings: times.map((at, index) => standing(`r${index}`, at === undefined ? { remotes: [], remote: null } : { fetchedAt: at })), changes: [], notOnABranch: [] })
    return [fetchedAt, unfetched]
  }
  assert.deepEqual([said(5, 3), said(5, null), said(null, null), said(5, undefined), said(undefined)], [[3, 0], [null, 1], [null, 2], [5, 0], [null, 0]])
})

test('in a task folder, every repository belongs on the branch of the task', async () => {
  const folder = manyRepos('api', 'docs', 'web')
  orcaProject(folder)
  const task = newTask(folder, 'login', ['api', 'web'])
  git(join(task, 'web'), 'switch', '-qc', 'something-else')
  const found = await lookAt(task)
  const all = repositoriesOf(found)
  assert.deepEqual(short(all), ['api | login | home | Not on a remote yet', 'web | something-else | away | Not on a remote yet'])
  assert.deepEqual([all.home, all.isTask, all.away], ['login', true, ['docs']])
  // Git doesn't let two places have the same branch, and people know the other one by its name in Orca.
  const [api] = found.standings
  const workspaces = [{ path: folder, name: 'Shop' }, { path: task, name: 'Sign in' }]
  const { branches, more } = branchRows(await branchesIn(api.folder, api.remotes), api, workspaces)
  const rows = branches.map(({ name, isCurrent, where }) => [name, isCurrent, where])
  assert.deepEqual([rows, more], [[['login', true, null], ['main', false, 'Shop']], 0])
  assert.deepEqual(branchRows(await branchesIn(api.folder, api.remotes), api, []).branches.find(({ name }) => name === 'main').where, join(folder, 'api').replaceAll('\\', '/'))
})

test('shows the branches that only a remote has, the newest first', async () => {
  const folder = join(manyRepos('api'), 'api')
  const date = (day) => ({ GIT_COMMITTER_DATE: `2026-01-0${day}T12:00:00Z` })
  const make = (name, day) => {
    git(folder, 'switch', '-qc', name, 'main')
    Object.assign(process.env, date(day))
    commit(folder, { [`${name}.js`]: 'x\n' })
    delete process.env.GIT_COMMITTER_DATE
  }
  make('old', 2)
  make('new', 4)
  make('theirs', 3)
  push(folder, 'theirs')
  push(folder, 'new')
  git(folder, 'switch', '-q', 'old')
  git(folder, 'branch', '-qD', 'theirs')
  git(folder, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
  const all = await branchesIn(folder, ['origin'])
  assert.deepEqual(all.filter(({ name }) => name !== 'main').map(({ name, remote }) => [name, remote]), [['new', null], ['theirs', 'origin'], ['old', null]])
  assert.deepEqual(branchRows(all, { branch: 'old', folder, home: 'main' }, []).branches.map(({ name }) => name), ['old', 'main', 'new', 'theirs'])
})

const standing = (repo, more = {}) => ({
  repo, folder: `/shop/${repo}`, mark: `mark-${repo}`, branch: 'login', head: 'a', busy: null, isBare: false, isLone: false, changed: 0, added: 0, inner: 0, follows: { remote: 'origin', name: 'login' }, isIts: true,
  namesake: null, ahead: 0, behind: 0, home: 'main', elsewhere: [], names: ['login', 'main'], remotes: ['origin'], remote: 'origin', ...more
})
const wanted = (standings, to = 'main') => standings.map((item) => ({ repo: item.repo, to, standing: item }))
const nowhere = { isTask: false, agentsAt: () => null }

test('says what will happen before it sends many of them to another branch', () => {
  const items = wanted([standing('api'), standing('web', { branch: null }), standing('docs', { changed: 2 }), standing('lib', { changed: 1, added: 1 }), standing('infra', { branch: 'main' })])
  const question = questionFor({ action: 'switch' }, items, nowhere)
  assert.equal(question.title, 'Switch 2 repositories to main?')
  assert.deepEqual(question.moves, [{ repo: 'api', text: 'login → main' }, { repo: 'web', text: 'No branch → main' }])
  assert.deepEqual(question.stays.map(({ repos, text }) => [repos, text]), [[['docs', 'lib'], '2 files not committed.']])
  assert.deepEqual(question.ask, { action: 'switch', isOne: false, sure: ['plan'], repos: [{ repo: 'api', folder: '/shop/api', mark: 'mark-api', to: 'main' }, { repo: 'web', folder: '/shop/web', mark: 'mark-web', to: 'main' }] })
  assert.equal(questionFor(question.ask, items.slice(0, 2), nowhere), null)
  // An agent can have started since then.
  for (const asked of [{ action: 'switch' }, question.ask]) assert.deepEqual([questionFor(asked, items, { ...nowhere, agentsAt: () => 'around' })].map(({ title, confirm, ask }) => [title, confirm, ask]), [['An agent is at work here', null, null]])
  const nothing = questionFor({ action: 'switch' }, items.slice(2), nowhere)
  assert.deepEqual([nothing.title, nothing.confirm, nothing.stays.length], ['No repository can switch now', null, 1])
  const others = questionFor({ action: 'switch' }, [...wanted([standing('api')]), ...wanted([standing('web')], 'develop')], nowhere)
  assert.equal(others.title, 'Switch 2 repositories to their main branches?')
})

test('only asks about one repository when there is a reason, and never twice about the same', () => {
  const one = (more, how = nowhere, sure = []) => questionFor({ action: 'switch', isOne: true, sure }, wanted([standing('api', more)]), how)
  assert.equal(one(), null)
  assert.deepEqual([one({ added: 1 }).text, one({ added: 2 }).text], ["1 new file isn't committed yet, and comes along to main.", "2 new files aren't committed yet, and come along to main."])
  // The answer to this is no, and nobody has to say yes before that.
  assert.equal(one({ added: 1, changed: 1 }), null)
  const inTask = { isTask: true, agentsAt: () => 'around' }
  const all = one({ added: 1, home: 'login' }, inTask)
  assert.deepEqual(all.ask.sure, ['agent', 'task', 'files'])
  assert.equal(all.text, "An agent is at work in this workspace, and it doesn't expect another branch. This workspace is for login. What agents do in api from then on isn't on that branch. 1 new file isn't committed yet, and comes along to main.")
  assert.equal(one({ added: 1, home: 'login' }, inTask, all.ask.sure), null)
  assert.deepEqual(one({ added: 1, home: 'login' }, inTask, ['files', 'task']).ask.sure, ['files', 'task', 'agent'])
  const busy = one({}, { ...nowhere, agentsAt: () => 'in' }, ['agent'])
  assert.deepEqual([busy.title, busy.confirm], ['An agent is at work in api', null])
  // The answer is about the same branch as the question, and there can be one here and one on the remote.
  for (const about of [{ remote: null }, { remote: 'origin' }, {}]) assert.deepEqual(questionFor({ action: 'switch', isOne: true }, [{ ...wanted([standing('api', { added: 1 })])[0], ...about }], nowhere).ask.repos, [{ repo: 'api', folder: '/shop/api', mark: 'mark-api', to: 'main', ...about }])
})

test('asks before a pull only when an agent is at work, and never before a fetch', () => {
  const items = wanted([standing('api'), standing('web')])
  const busy = { ...nowhere, agentsAt: (folder) => (folder.endsWith('web') ? 'around' : null) }
  assert.deepEqual([questionFor({ action: 'pull' }, items, nowhere), questionFor({ action: 'fetch' }, items, busy)], [null, null])
  const { title, ask } = questionFor({ action: 'pull' }, items, busy)
  assert.deepEqual([title, ask.sure, questionFor(ask, items, busy)], ['An agent is at work here', ['agent'], null])
  // Nothing can change in this one.
  assert.equal(questionFor({ action: 'pull' }, [items[0], ...wanted([standing('web', { branch: null })])], busy), null)
})

test('an agent that starts in the meantime is a reason to wait, unless somebody said yes to that', () => {
  const said = (action, isOne, sure = []) => ['in', 'around', null].map((where) => objectionTo({ action, isOne, sure }, where)?.split('. ')[1] ?? null)
  const [wait, look] = ["Wait until it's done.", 'Look at it, and press once more.']
  assert.deepEqual([said('pull', false), said('pull', false, ['agent'])], [[look, look, null], [null, null, null]])
  assert.deepEqual([said('switch', false, ['plan']), said('switch', true), said('switch', true, ['agent'])], [[wait, wait, null], [wait, look, null], [wait, null, null]])
})

const jobOf = (kind, results, more = {}) => jobView({ kind, at: 1, total: results.length, doing: [], results: results.map(([repo, state, text = '', trouble]) => ({ repo, state, text, ...(trouble && { trouble }) })), isRunning: false, isStopping: false, isEnding: false, ...more })

test('says what became of all of them, and what somebody has to look at', () => {
  const job = jobOf('pull', [['web', 'done', '3 new commits'], ['api', 'done', '1 new commit'], ['docs', 'same', 'Nothing new.'], ['lib', 'stays', '2 files not committed.'], ['mobile', 'failed', "Can't reach origin. Are you online?"], ['infra', 'failed', "Can't reach origin. Are you online?"]])
  assert.deepEqual([job.tone, job.title], ['danger', '2 updated · 1 had nothing new · 1 skipped · 2 failed'])
  assert.deepEqual(job.open, [{ repos: ['mobile', 'infra'], tone: 'danger', text: "Can't reach origin. Are you online?" }, { repos: ['lib'], tone: 'warning', text: '2 files not committed.' }])
  assert.deepEqual([job.fine, job.failed], [[{ repo: 'api', text: '1 new commit' }, { repo: 'web', text: '3 new commits' }], ['mobile', 'infra'].map((repo) => ({ repo, folder: null, branch: null }))])
  assert.deepEqual([jobOf('fetch', [['api', 'done'], ['web', 'done']])].map(({ tone, title, fine }) => [tone, title, fine]), [['success', '2 fetched', []]])
  // Nobody can say about this one that it had nothing new.
  assert.deepEqual([jobOf('pull', [['api', 'same', 'Nothing new.'], ['web', 'alone', "login isn't on a remote yet."]])].map(({ tone, title, open }) => [tone, title, open]), [['success', '1 had nothing new · 1 not on a remote', []]])
  const stopped = jobOf('switch', [['api', 'done', 'login → main'], ['web', 'stopped'], ['docs', 'stopped']])
  assert.deepEqual([stopped.tone, stopped.title], ['neutral', '1 switched · 2 not started'])
  const odd = jobOf('switch', [['api', 'done', 'login → main', 'Git said: no more space'], ['web', 'done', 'login → main']])
  assert.deepEqual([odd.tone, odd.title, odd.open], ['warning', '2 switched', [{ repos: ['api'], tone: 'warning', text: 'Git said: no more space' }]])
})

test('offers to sum up what a pull brought, as long as it brought something', () => {
  const brought = { folder: '/code/shop/api', branch: 'main', from: 'a', to: 'b', commits: 1 }
  const summaryOf = (results, more = {}) => jobView({ kind: 'pull', at: 1, total: results.length, doing: [], isRunning: false, isStopping: false, isEnding: false, results: results.map(([repo, state, more]) => ({ repo, state, text: '', ...more })), ...more }).summary
  const none = { state: 'none', problem: '' }
  assert.deepEqual([summaryOf([['api', 'done', { brought }]]), summaryOf([['api', 'done', { brought }], ['web', 'failed']]), summaryOf([['api', 'unsure', { brought }], ['web', 'stopped']])], [none, none, none])
  assert.deepEqual([summaryOf([['api', 'same'], ['web', 'failed']]), summaryOf([['api', 'done']], { kind: 'fetch' }), summaryOf([['api', 'done', { brought }]], { total: 2, isRunning: true })], [null, null, null])
  assert.deepEqual(summaryOf([['api', 'done', { brought }]], { summary: { state: 'open', problem: '' } }), { state: 'open', problem: '' })
  // The panel doesn't have to know where the repositories are.
  assert.doesNotMatch(JSON.stringify(jobView({ kind: 'pull', at: 1, total: 1, doing: [], results: [{ repo: 'api', state: 'done', text: '', brought }], isRunning: false })), /code/)
})

test('says what became of a single one, and how far something is', () => {
  const one = (...about) => [jobOf(...about)].map(({ tone, title, text, failed }) => [tone, title, text, failed])[0]
  assert.deepEqual(one('pull', [['api', 'done', '3 new commits']]), ['success', 'api was updated', '3 new commits', []])
  assert.deepEqual(one('pull', [['api', 'same', 'Nothing new.']]), ['neutral', 'Nothing new for api', '', []])
  assert.deepEqual(one('pull', [['api', 'alone', "login isn't on a remote yet."]]), ['neutral', 'Nothing to pull for api', "login isn't on a remote yet.", []])
  assert.deepEqual(one('switch', [['api', 'stays', '1 file not committed.']]), ['warning', 'api stays as it is', '1 file not committed.', []])
  assert.deepEqual(one('fetch', [['api', 'failed', "origin isn't there."]]), ['danger', "Couldn't fetch api", "origin isn't there.", [{ repo: 'api', folder: null, branch: null }]])
  assert.deepEqual(one('switch', [['api', 'unsure', 'It took more than 10 minutes.']]), ['danger', 'Look at api', 'It took more than 10 minutes.', []])
  const running = (more) => [jobOf('pull', [['api', 'done']], { total: 4, isRunning: true, ...more })].map(({ title, text, done, total }) => [title, text, done, total])[0]
  assert.deepEqual(running({ doing: ['web', 'docs'] }), ['Pulling 1 of 4', 'web and docs', 1, 4])
  assert.deepEqual(running({ isEnding: true }), ['Pulling 1 of 4', 'Looking at them again', 1, 4])
  assert.deepEqual([jobOf('fetch', [], { total: 1, isRunning: true, doing: ['api'] })].map(({ title, only }) => [title, only]), [['Fetching api', 'api']])
})
