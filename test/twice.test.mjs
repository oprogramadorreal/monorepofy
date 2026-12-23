// A pull request is one piece of work, also when it's checked out a second time or when its branch goes somewhere else.
import assert from 'node:assert/strict'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { groupWork } from '../src/changes.mjs'
import { describe } from '../src/descriptions.mjs'
import { relatedTo } from '../src/related.mjs'
import { report } from '../src/report.mjs'
import { approvalOf, cardOf, nextOf, notesOf, viewOf } from '../src/view.mjs'
import { setViewed, stateOf } from '../src/viewed.mjs'
import { commit, git, manyRepos, newTask, openSession, orcaProject, pull, push, saveRun, write } from './helpers.mjs'
import { described, piece, project, task } from './pieces.mjs'

const follow = (repo, branch, remote, name = branch) => {
  git(repo, 'config', `branch.${branch}.remote`, remote)
  git(repo, 'config', `branch.${branch}.merge`, `refs/heads/${name}`)
}

/** Two repositories in a task folder. Both have a pull request, and web needs the one of api. */
async function newLogin({ isDescribed = true } = {}) {
  const folder = manyRepos('api', 'web')
  const root = newTask(folder, 'login', ['api', 'web'], { id: 'login' })
  const pulls = {}
  for (const [index, name] of ['api', 'web'].entries()) {
    const repo = join(root, name)
    const [baseHead, head] = [git(repo, 'rev-parse', 'main'), commit(repo, { 'login.js': 'x\n' })]
    push(repo, 'login')
    pulls[`example/${name}`] = [pull({ number: index + 1, branch: 'login', head, baseHead, repo: `example/${name}`, from: `example/${name}`, url: `https://github.com/example/${name}/pull/${index + 1}` })]
  }
  const checkouts = new Map(['api', 'web'].map((name) => [name, { branch: 'login', isLoose: false }]))
  if (isDescribed) await describe({ title: 'Add a login', repositories: [{ name: 'api', what: 'x' }, { name: 'web', what: 'x', after: ['api'] }] }, { folder, projectId: orcaProject(folder).id, task: 'task:login', by: 'Claude', checkouts })
  /** Every change from there: whether it's in that workspace, its parts with the branch and the folder of each, and what's next. */
  const see = async (from = folder) => {
    const session = openSession(from, pulls)
    await session.look()
    await session.askGitHub()
    const { found } = session
    const { changes, finished } = viewOf(found)
    return found.changes.map((change) => [[...changes, ...finished].find(({ id }) => id === change.id).title, change.isHere, change.parts.map(({ repo, branch, pull: its, place }) => `${repo} #${its?.number} ${branch} in ${place?.name ?? place?.kind ?? 'no folder'}`), nextOf(change).title])
  }
  return { folder, root, pulls, see, web: join(folder, 'web'), number2: pulls['example/web'][0] }
}

/** Adds a repository to what Orca writes down about a task folder. */
function addToTask(root, name, sourcePath, branch) {
  const file = join(root, '.orca-task-folder.json')
  const manifest = JSON.parse(readFileSync(file, 'utf8'))
  manifest.members.push({ memberId: name, displayName: name, kind: 'git', sourcePath, checkoutPath: join(root, name), relativePath: name, branch })
  writeFileSync(file, JSON.stringify(manifest))
}

/** What Orca does for somebody who looks at the pull request of web in a workspace of its own. */
function lookAtWeb(folder) {
  const root = newTask(folder, 'look', ['api', 'web'], { id: 'look' })
  const web = join(root, 'web')
  git(web, 'reset', '-q', '--hard', 'origin/login')
  git(web, 'config', 'branch.look.base', git(web, 'rev-parse', 'HEAD'))
  follow(web, 'look', 'origin', 'login')
  return { root, web }
}

const login = (isHere, where, next = 'Merge api #1 first', name = 'login') => [['Add a login', isHere, ['api #1 login in login', `web #2 ${name} in ${where}`], next]]

test('a second workspace for a pull request shows the change that it belongs to, and nothing else', async () => {
  const { folder, root, see, number2 } = await newLogin()
  const look = lookAtWeb(folder)
  assert.deepEqual(await see(), login(false, 'login'))
  assert.deepEqual(await see(root), login(true, 'login'))
  assert.deepEqual(await see(look.root), login(true, 'look', undefined, 'look'))
  // What somebody does there belongs to it too, wherever anybody looks from.
  write(look.web, 'notes.txt', 'x\n')
  for (const [from, isHere] of [[folder, false], [root, true], [look.root, true]]) assert.deepEqual(await see(from), login(isHere, 'look', "Commit what's left in web", 'look'))
  const head = commit(look.web)
  assert.deepEqual(await see(), login(false, 'look', 'Push web', 'look'))
  git(look.web, 'update-ref', 'refs/remotes/origin/login', head)
  number2.head = head
  // The first folder only doesn't have the newest commit yet.
  assert.deepEqual(await see(root), login(true, 'look', undefined, 'look'))
  // Both have something of their own.
  write(join(root, 'web'), 'more.txt', 'x\n')
  write(look.web, 'more.txt', 'x\n')
  assert.deepEqual(await see(), [['Add a login', false, ['api #1 login in login', 'web #2 login in login', 'web #2 look in look'], "Commit what's left in web on login and web on look"]])
})

test('the change keeps a pull request that is only checked out under another name', async () => {
  const { folder, root, see, web } = await newLogin()
  const look = lookAtWeb(folder)
  git(web, 'worktree', 'remove', '--force', join(root, 'web'))
  git(web, 'branch', '-qD', 'login')
  assert.deepEqual(await see(), login(false, 'look', undefined, 'look'))
  assert.deepEqual(await see(look.root), login(true, 'look', undefined, 'look'))
  // The other one keeps its workspace, and the order.
  rmSync(look.root, { recursive: true })
  git(web, 'worktree', 'prune')
  assert.deepEqual(await see(), login(false, 'no folder', undefined, 'look'))
})

test('and it keeps one that ended, or that a program opened, when nothing else has the name of its branch', async () => {
  const { folder, root, see, web, pulls, number2 } = await newLogin()
  const look = lookAtWeb(folder)
  git(web, 'worktree', 'remove', '--force', join(root, 'web'))
  git(web, 'branch', '-qD', 'login')
  number2.isOwn = false
  for (const [from, isHere] of [[folder, false], [look.root, true]]) assert.deepEqual(await see(from), login(isHere, 'look', undefined, 'look'))
  const [endedAt, { endedAt: never }] = [Date.now() + 1000, number2]
  for (const isOwn of [true, false]) {
    Object.assign(number2, { isOwn, state: 'merged', endedAt })
    assert.deepEqual(await see(), login(false, 'look', 'web was merged too soon', 'look'))
    Object.assign(pulls['example/api'][0], { state: 'merged', endedAt })
    for (const [from, isHere] of [[folder, false], [look.root, true]]) assert.deepEqual(await see(from), login(isHere, 'look', 'Merged', 'look'))
    Object.assign(pulls['example/api'][0], { state: 'open', endedAt: never })
    number2.state = 'closed'
    assert.deepEqual(await see(), login(false, 'look', 'Merge api #1 now', 'look'))
  }
  // Before anybody described this, it was about something else.
  number2.endedAt = 1000
  assert.deepEqual((await see()).map(([title, , parts, next]) => [title, parts, next]), [['Add a login', ['api #1 login in login', 'web #undefined login in no folder'], 'Merge api #1 now'], ['look', ['web #2 look in look'], 'Closed']])
  // Somebody opened another one from there since, also when a program did it. What's in the workspace goes there too.
  Object.assign(number2, { state: 'merged', endedAt })
  for (const isOwn of [true, false]) {
    pulls['example/web'][1] = { ...number2, number: 3, isOwn, head: 'f'.repeat(40), state: 'open', endedAt: never, url: 'https://github.com/example/web/pull/3' }
    assert.deepEqual((await see()).map(([title, , parts, next]) => [title, parts, next]), [['Add a login', ['api #1 login in login', 'web #3 look in look'], 'Merge api #1 first']])
  }
})

test('what an agent described can go on in another workspace, and a new one can have an old name', async () => {
  const { folder, root, see, web, pulls, number2 } = await newLogin()
  // Somebody deleted the workspace, and made another one for the same branch.
  git(web, 'worktree', 'remove', '--force', join(root, 'web'))
  const again = newTask(folder, 'again', ['api'], { id: 'again' })
  git(web, 'worktree', 'add', '-q', join(again, 'web'), 'login')
  addToTask(again, 'web', join(folder, 'web'), 'login')
  assert.deepEqual(await see(), login(false, 'again'))
  assert.deepEqual(await see(again), login(true, 'again'))
  // Or the branch is gone too, and then they made one from the pull request, or from what was pushed.
  const removeAgain = () => {
    git(web, 'worktree', 'remove', '--force', join(again, 'web'))
    git(web, 'branch', '-qD', 'login')
  }
  removeAgain()
  await new Promise((resolve) => setTimeout(resolve, 1100))
  git(web, 'worktree', 'add', '-qb', 'login', join(again, 'web'), 'origin/login')
  assert.deepEqual(await see(), login(false, 'again'))
  pulls['example/web'] = []
  assert.deepEqual(await see(), [['Add a login', false, ['api #1 login in login', 'web #undefined login in again'], 'Open a pull request for web']])
  // All of it can be in main already. Then only the pull request says what it was.
  pulls['example/web'] = [number2]
  Object.assign(number2, { state: 'merged', endedAt: Date.now() })
  const main = git(web, 'rev-parse', 'origin/main')
  git(web, 'update-ref', 'refs/remotes/origin/main', number2.head)
  const before = (where) => [['Add a login', false, ['api #1 login in login', `web #2 login in ${where}`], 'web was merged too soon']]
  assert.deepEqual(await see(), before('again'))
  git(web, 'update-ref', 'refs/remotes/origin/main', main)
  // It was merged, and all of it is gone. Some time later, the same name is good for something else.
  removeAgain()
  assert.deepEqual(await see(), before('no folder'))
  const other = newTask(folder, 'login', ['web'], { id: 'other' })
  const head = commit(join(other, 'web'), { 'other.js': 'x\n' })
  const seen = async () => (await see()).map(([title, , parts]) => [title, ...parts])
  const separate = (number) => [['Add a login', 'api #1 login in login', 'web #undefined login in no folder'], ['login', `web #${number} login in login`]]
  assert.deepEqual(await seen(), separate(undefined))
  pulls['example/web'].push({ ...number2, number: 3, head, state: 'open', createdAt: Date.now() + 1000, endedAt: null, url: 'https://github.com/example/web/pull/3' })
  push(web, 'login')
  assert.deepEqual(await seen(), separate(3))
  // A second workspace for that one doesn't change it.
  lookAtWeb(folder)
  assert.deepEqual(await seen(), separate(3))
})

test("a pull request of somebody else isn't what an agent described when a branch here has the same name", async () => {
  const { folder, root, see, web, number2 } = await newLogin()
  lookAtWeb(folder)
  const mine = join(root, 'web')
  number2.isOwn = false
  git(web, 'remote', 'add', 'me', 'https://github.com/me/web.git')
  git(web, 'config', 'branch.login.pushRemote', 'me')
  git(mine, 'reset', '-q', '--hard', 'main')
  commit(mine, { 'again.js': 'x\n' })
  assert.deepEqual(await see(), [['Add a login', false, ['api #1 login in login', 'web #undefined login in login'], 'Open a pull request for web'], ['look', false, ['web #2 look in look'], 'web #2 is ready to merge']])
})

test("without a description, a pull request is still in the workspace where it's from", async () => {
  const { folder, root, see } = await newLogin({ isDescribed: false })
  const look = lookAtWeb(folder)
  const line = (isHere, where, name) => [['login', isHere, ['api #1 login in login', `web #2 ${name} in ${where}`], 'api #1 and web #2 are ready to merge']]
  assert.deepEqual(await see(), line(false, 'login', 'login'))
  assert.deepEqual(await see(root), line(true, 'login', 'login'))
  assert.deepEqual(await see(look.root), line(true, 'look', 'look'))
  // What's new in the other workspace is something else.
  commit(join(look.root, 'api'), { 'other.js': 'x\n' })
  assert.deepEqual((await see()).sort(([a], [b]) => a.localeCompare(b)), [...line(false, 'login', 'login'), ['look', false, ['api #undefined look in look'], 'Open a pull request for api']])
})

test('an approval counts for the same commit in every workspace', async () => {
  const { folder, root, pulls } = await newLogin()
  const look = lookAtWeb(folder)
  const commits = ['api', 'web'].map((repo) => ({ repo, id: pulls[`example/${repo}`][0].head, branch: 'login', base: pulls[`example/${repo}`][0].baseHead }))
  saveRun({ workspace: root, status: 'approved', rounds: [{ number: 1, result: 'approved', commits }] })
  const about = async (from) => {
    const session = openSession(from, pulls)
    await session.look()
    await session.askGitHub()
    const { title, text } = approvalOf(session.found.changes[0])
    return `${title}. ${text}`
  }
  for (const from of [folder, root, look.root]) assert.equal(await about(from), 'Approved by Codex. Exactly as it is now.')
  commit(look.web, { 'more.js': 'x\n' })
  for (const from of [folder, root, look.root]) assert.equal(await about(from), "Changed after the approval. The version of web that Codex approved is in the pull request, and not what's here now.")
})

test('a review in the second workspace is about the pull request there', async () => {
  const { folder, root, pulls, number2 } = await newLogin()
  const look = lookAtWeb(folder)
  const start = { repos: Object.fromEntries(['api', 'web'].map((name) => [name, { head: git(join(look.root, name), 'rev-parse', 'HEAD'), branch: 'look', changes: {} }])) }
  const about = async (more, from = folder) => {
    saveRun({ id: 'in-the-second', title: 'Fix the comments', workspace: look.root, start, ...more })
    const session = openSession(from, pulls)
    await session.look()
    await session.askGitHub()
    const { changes, looseRuns } = session.found
    return [looseRuns.map(({ title }) => title), changes.map((change) => [change.title, nextOf(change).title, approvalOf(change)?.text])]
  }
  assert.deepEqual(await about(), [['Fix the comments'], [['Add a login', 'Merge api #1 first', undefined]]])
  const base = number2.head
  const id = commit(look.web, { 'more.js': 'x\n' })
  for (const from of [folder, root, look.root]) assert.deepEqual(await about({}, from), [[], [['Add a login', 'Claude is on it', undefined]]])
  git(look.web, 'update-ref', 'refs/remotes/origin/login', id)
  number2.head = id
  const rounds = [{ number: 1, result: 'approved', commits: [{ repo: 'web', id, branch: 'look', base }] }]
  assert.deepEqual(await about({ status: 'approved', rounds }), [[], [['Add a login', 'Merge api #1 first', "web has earlier commits that aren't part of it. api isn't part of it."]]])
})

test("an agent reads about the change that it's looking at", async () => {
  const { folder, pulls } = await newLogin()
  const session = openSession(lookAtWeb(folder).root, pulls)
  await session.look()
  await session.askGitHub()
  assert.match(report(session.found), /## In this workspace\n### Add a login[^]*\n2\. web, on look/)
  assert.doesNotMatch(report(session.found), /Nothing changed yet|## Other work/)
})

test("somebody's own pull request stays the one of its branch when Git pushes that somewhere else by now", async () => {
  const { root, see, web, pulls, number2 } = await newLogin()
  const mine = join(root, 'web')
  git(web, 'remote', 'add', 'me', 'https://github.com/me/web.git')
  const pushToMe = () => (git(mine, 'update-ref', 'refs/remotes/me/login', 'HEAD'), follow(mine, 'login', 'me'))
  pushToMe()
  assert.deepEqual(await see(), login(false, 'login'))
  commit(mine, { 'more.js': 'x\n' })
  const session = openSession(root, { ...pulls, 'example/api': [] })
  const says = async () => {
    await session.look()
    await session.askGitHub({ isUrgent: true })
    const change = session.found.changes[0]
    const part = change.parts.at(-1)
    return [nextOf({ ...change, parts: [{ ...part, after: [] }] }), notesOf(part, [part]).map(({ text }) => text)]
  }
  for (const isPushed of [false, true]) {
    if (isPushed) pushToMe()
    assert.deepEqual(await see(), login(false, 'login', 'Push web'))
    const [{ title, text }, notes] = await says()
    assert.deepEqual([title, text], ['Push web', "1 commit isn't in the pull request yet. Git pushes web to me/login, but web #2 comes from origin/login."])
    assert.ok(notes.includes('Git pushes it to me/login, but the pull request comes from origin/login'))
  }
  // Somebody opens another one from there. Both are for the same change, and both wait.
  pulls['example/web'].push({ ...number2, number: 3, head: git(mine, 'rev-parse', 'HEAD'), from: 'me/web', url: 'https://github.com/example/web/pull/3' })
  assert.deepEqual(await see(), [['Add a login', false, ['api #1 login in login', 'web #2 login in no folder', 'web #3 login in login'], 'Merge api #1 first']])
  assert.equal((await says())[0].title, 'web #3 is ready to merge')
})

test('what an agent described has every pull request from its branch, also one for something else', async () => {
  const { root, see, web, number2 } = await newLogin()
  const mine = join(root, 'web')
  // Somebody started again from main and pushes that to their own copy. The first pull request is still open.
  git(web, 'remote', 'add', 'me', 'https://github.com/me/web.git')
  git(web, 'config', 'branch.login.pushRemote', 'me')
  git(mine, 'reset', '-q', '--hard', 'main')
  assert.deepEqual(await see(), login(false, 'login'))
  commit(mine, { 'again.js': 'x\n' })
  assert.deepEqual(await see(), [['Add a login', false, ['api #1 login in login', 'web #2 login in no folder', 'web #undefined login in login'], 'Open a pull request for web on login']])
  // Somebody else's with the same name isn't part of it.
  number2.isOwn = false
  assert.deepEqual(await see(), [['Add a login', false, ['api #1 login in login', 'web #undefined login in login'], 'Open a pull request for web']])
})

test('one that is still open counts more than one that ended', async () => {
  const folder = manyRepos('web')
  const web = join(folder, 'web')
  git(web, 'switch', '-qc', 'login')
  const [baseHead, head] = [git(web, 'rev-parse', 'main'), commit(web, { 'login.js': 'x\n' })]
  push(web, 'login')
  git(web, 'switch', '-qc', 'look')
  git(web, 'config', 'branch.look.base', head)
  follow(web, 'look', 'origin', 'login')
  git(web, 'branch', '-qD', 'login')
  const about = { baseHead, head, repo: 'example/web', from: 'example/web' }
  const [open, ended, closed] = [pull({ ...about, number: 1, branch: 'login', isOwn: false }), pull({ ...about, number: 2, branch: 'look', into: 'other', state: 'merged', endedAt: 5000 }), pull({ ...about, number: 1, branch: 'login', state: 'closed', endedAt: 5000 })]
  const numberOf = async (...pulls) => {
    const session = openSession(folder, { 'example/web': pulls })
    await session.look()
    await session.askGitHub()
    return session.found.changes[0].parts[0].pull.number
  }
  assert.equal(await numberOf(ended, open), 1)
  assert.equal(await numberOf(ended, closed), 1)
  assert.equal(await numberOf({ ...ended, state: 'open' }, closed), 2)
  // From where it goes, one counts first.
  assert.equal(await numberOf({ ...ended, state: 'open' }, open), 1)
})

const open = (number, more = {}) => ({ pull: pull({ number, url: `https://github.com/example/web/pull/${number}`, branch: 'login', ...more }), notInPull: 0, onlyInPull: 0 })
const both = () => groupWork({
  project,
  descriptions: [described({ title: 'Add a login', task: 'task:login', repositories: [{ name: 'api', branch: 'login', what: 'x', after: [] }, { name: 'web', branch: 'login', what: 'x', after: ['api'] }] })],
  pieces: [
    piece('api', 'login', { place: task(), ...open(1, { url: 'https://github.com/example/api/pull/1', repo: 'example/api' }) }),
    piece('web', 'login', { place: task(), ...open(2, { repo: 'example/web' }), uncommitted: 1 }),
    piece('web', 'look', { place: task('look'), ...open(2, { repo: 'example/web' }), uncommitted: 1 })
  ]
}).changes

test('one pull request is counted and named once', () => {
  const [change, ...others] = both()
  const visibility = new Map([['example/api', 'private'], ['example/web', 'private']])
  assert.deepEqual([others, change.parts.map(({ repo, branch, step }) => [repo, branch, step])], [[], [['api', 'login', 1], ['web', 'login', 2], ['web', 'look', 2]]])
  assert.deepEqual([cardOf(change).pulls, cardOf(change).way], [{ all: 2, merged: 0 }, 'api → web'])
  assert.match(relatedTo(change, change.parts[0], visibility).text, /1\. example\/api#1 \(this one\)\n2\. example\/web#2\n/)
  assert.match(relatedTo(change, change.parts[2], visibility).text, /1\. example\/api#1\n2\. example\/web#2 \(this one\)\n/)
})

test('what somebody read of a pull request is read in every workspace', async () => {
  const [, first, second] = both()[0].parts
  const file = { path: 'app.js', before: 'a', after: 'b' }
  await setViewed(first, [file], true)
  assert.deepEqual([first, second, piece('web', 'other')].map((part) => stateOf(part, file)), ['viewed', 'viewed', 'new'])
})
