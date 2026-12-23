import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { describe } from '../src/descriptions.mjs'
import { nextOf } from '../src/view.mjs'
import { commit, git, gitHub, linesOf, manyRepos, newFolder, newRepo, openSession, pull, push } from './helpers.mjs'

const DAY_MS = 24 * 60 * 60_000

test('old branches are only counted, unless somebody named them or they have an open pull request', async () => {
  const folder = manyRepos('api', 'web')
  const api = join(folder, 'api')
  for (const name of ['old', 'open', 'fresh']) {
    git(api, 'switch', '-qc', name, 'main')
    commit(api, { [`${name}.js`]: 'x\n' })
  }
  git(api, 'switch', '-q', 'main')
  const later = Date.now() + 40 * DAY_MS
  const session = openSession(folder, { 'example/api': [pull({ branch: 'open', head: git(api, 'rev-parse', 'open'), baseHead: git(api, 'rev-parse', 'main') })], 'example/web': [] })
  await session.look()
  await session.askGitHub()
  assert.deepEqual(linesOf(session.found).flat().length, 3)
  const found = await session.sum(later)
  assert.deepEqual(linesOf(found), [['api open name open.js']])
  assert.deepEqual(found.older.map(({ branch }) => branch), ['fresh', 'old'])
})

test('what somebody named a long time ago is over, and no question for GitHub anymore', async () => {
  const folder = manyRepos('api', 'web')
  const now = Date.now()
  const describeOn = (branch, days) => describe({ title: branch, repositories: [{ name: 'api' }] }, { folder, task: `task:${branch}`, by: 'Claude', checkouts: new Map([['api', { branch, isLoose: false }]]), now: now - days * DAY_MS })
  let asked
  const session = openSession(folder, {}, { ask: async (wanted) => gitHub({})((asked = wanted)) })
  const askedAbout = async () => {
    await session.look()
    await session.askGitHub({ isUrgent: true, now })
    return asked.find(({ slug }) => slug === 'example/api').branches
  }
  const titles = () => session.found.changes.map(({ title }) => title).sort()
  for (const [branch, days] of [['new', 1], ['older', 29], ['old', 31]]) await describeOn(branch, days)
  assert.deepEqual([await askedAbout(), titles()], [['main', 'new', 'older'], ['new', 'older']])
  // One question can't have everything in it that somebody does in a busy month.
  for (let index = 0; index < 39; index++) await describeOn(`newer-${index}`, 0)
  const branches = await askedAbout()
  assert.deepEqual([branches.length, branches.includes('new'), branches.includes('older')], [41, true, false])
  assert.deepEqual([titles().length, titles().includes('new'), titles().includes('older')], [40, true, false])
})

test('as long as one part of a change is open, GitHub is asked about all of it', async () => {
  const folder = manyRepos('api', 'web')
  const now = Date.now()
  const web = join(folder, 'web')
  git(web, 'switch', '-qc', 'slow')
  const head = commit(web, { 'slow.js': 'x\n' })
  git(web, 'switch', '-q', 'main')
  const checkouts = new Map(['api', 'web'].map((name) => [name, { branch: 'slow', isLoose: false }]))
  await describe({ title: 'Take it slow', repositories: [{ name: 'api' }, { name: 'web', after: ['api'] }] }, { folder, task: null, by: 'Claude', checkouts, now: now - 40 * DAY_MS })
  const at = now + 31 * DAY_MS
  const other = { branch: 'slow', head: 'f'.repeat(40), isOwn: false }
  const session = openSession(folder, { 'example/api': [pull({ number: 5, ...other, state: 'merged', endedAt: now })], 'example/web': [pull({ number: 6, branch: 'slow', head, baseHead: git(web, 'rev-parse', 'main'), from: 'example/web' })] })
  const { ask } = session.others
  const asked = []
  session.others.ask = async (wanted) => {
    asked.push(Object.fromEntries(wanted.map(({ slug, branches }) => [slug, branches])))
    const { repos, ...more } = await ask(wanted)
    // It only answers what somebody asked, and what the person has open.
    for (const [slug, repo] of repos) repos.set(slug, { ...repo, pulls: repo.pulls.filter(({ branch, isOwn }) => isOwn || asked.at(-1)[slug].includes(branch)) })
    return { repos, ...more }
  }
  for (let times = 0; times < 2; times++) {
    await session.look({ now: at + times * 1000 })
    await session.askGitHub({ now: at + times * 1000 })
  }
  assert.deepEqual(asked.map((question) => question['example/api']), [['main'], ['main', 'slow']])
  const { changes: [change] } = session.found
  assert.deepEqual([change.title, change.parts.map(({ repo, isMerged }) => [repo, isMerged]), nextOf(change).title], ['Take it slow', [['api', true], ['web', false]], 'Merge web #6 now'])
})

test("a branch that nobody asked GitHub about can have a pull request", async () => {
  const folder = manyRepos('api', 'web')
  const api = join(folder, 'api')
  // All of them at once, because Git is slow to start on Windows.
  const seconds = Math.floor(Date.now() / 1000)
  const branches = Array.from({ length: 22 }, (_, index) => `commit refs/heads/work-${index}\ncommitter Test <test@example.com> ${seconds} +0000\ndata 4\nWork\nfrom refs/heads/main^0\nM 100644 inline work.js\ndata ${String(index).length}\n${index}\n`)
  execFileSync('git', ['fast-import', '--quiet'], { cwd: api, input: branches.join('') })
  const session = openSession(folder, { 'example/api': [], 'example/web': [] })
  await session.look()
  await session.askGitHub()
  const says = Map.groupBy(session.found.changes, (change) => nextOf(change).title)
  assert.deepEqual([...says].map(([title, changes]) => [title, changes.length]).sort(), [['No word from GitHub about api', 2], ['Open a pull request for api', 20]])
  // This one is new, and the question for it is on its way.
  git(api, 'switch', '-qc', 'newest', 'main')
  commit(api, { 'work.js': 'x\n' })
  await session.look()
  assert.equal(nextOf(session.found.changes.find(({ parts: [part] }) => part.branch === 'newest')).title, 'Asking GitHub about api')
})

test('shows what a pull request changes as soon as its commits are here', async () => {
  const folder = manyRepos('api', 'web')
  const api = join(folder, 'api')
  const elsewhere = newRepo(join(newFolder(), 'api'))
  git(elsewhere, 'switch', '-qc', 'login')
  const head = commit(elsewhere, { 'login.js': 'x\n' })
  const session = openSession(folder, { 'example/api': [pull({ branch: 'login', head, baseHead: git(api, 'rev-parse', 'main') })], 'example/web': [] })
  await session.look()
  await session.askGitHub()
  assert.deepEqual(linesOf(session.found), [['api login name ']])
  git(api, 'fetch', '-q', elsewhere, 'login')
  session.touch(join(api, '.git', 'FETCH_HEAD'))
  assert.deepEqual(linesOf(await session.look({ isWatched: true })), [['api login name login.js']])
})

test('asks GitHub again after a push, but not every time', async () => {
  const folder = manyRepos('api', 'web')
  const api = join(folder, 'api')
  git(api, 'switch', '-qc', 'login')
  commit(api, { 'login.js': 'x\n' })
  let times = 0
  const session = openSession(folder, {}, { ask: async (wanted) => (times++, gitHub({})(wanted)) })
  await session.look()
  const at = Date.now()
  assert.equal(await session.askGitHub({ now: at }), true)
  assert.equal(await session.askGitHub({ now: at + 1000 }), false)
  push(api, 'login')
  assert.equal(await session.askGitHub({ now: at + 2000 }), true)
  assert.equal(await session.askGitHub({ now: at + 3000 }), false)
  assert.equal(await session.askGitHub({ now: at + 3000, isUrgent: true }), true)
  assert.equal(await session.askGitHub({ now: at + 70_000 }), true)
  assert.equal(times, 4)
})

test('the newest question counts, whichever answer comes first', async () => {
  const folder = manyRepos('api', 'web')
  const api = join(folder, 'api')
  git(api, 'switch', '-qc', 'login')
  const head = commit(api, { 'login.js': 'x\n' })
  const waiting = []
  const session = openSession(folder, {}, { ask: (wanted) => new Promise((resolve) => waiting.push((more, { visibility = 'private', problem = null, only = null } = {}) => {
    const some = wanted.filter(({ slug }) => !only || slug === only)
    resolve(gitHub({ 'example/api': [pull({ branch: 'login', head, baseHead: git(api, 'rev-parse', 'main'), ...more })], 'example/web': [] }, { visibility })(some).then((answer) => ({ ...answer, problem })))
  })) })
  const failed = { checks: { state: 'failed', failed: [] } }
  const next = () => nextOf(session.found.changes[0]).title
  /** Asks this many times at once, and answers in the order that somebody gives. */
  async function askAll(...answers) {
    const asked = []
    for (const _ of answers) {
      asked.push(session.askGitHub({ isUrgent: true }))
      while (waiting.length < asked.length) await sleep(5)
    }
    const [these, said] = [waiting.splice(0), []]
    for (const { at, says } of answers.map((says, at) => ({ at, says })).sort((a, b) => a.says.after - b.says.after)) {
      these[at](...says.with)
      said.push([await asked[at], next()])
    }
    return said
  }
  await session.look()
  // The first one passed, and then the checks failed.
  assert.deepEqual(await askAll({ after: 2, with: [{}] }, { after: 1, with: [failed, { visibility: 'public' }] }), [[true, 'Checks failed in api #1'], [false, 'Checks failed in api #1']])
  assert.equal(session.found.visibility.get('example/api'), 'public')
  assert.equal(await session.askGitHub(), false)
  assert.deepEqual(await askAll({ after: 1, with: [failed] }, { after: 2, with: [{}] }), [[true, 'Checks failed in api #1'], [true, 'api #1 is ready to merge']])
  // When the newest one has no answer, an older one is still better than nothing. But nothing is ready because of that.
  const lost = [{}, { problem: "GitHub didn't answer in time.", only: 'nobody' }]
  assert.deepEqual(await askAll({ after: 2, with: [failed] }, { after: 1, with: lost }), [[true, 'No word from GitHub about api #1'], [true, 'Checks failed in api #1']])
  assert.deepEqual(await askAll({ after: 3, with: [failed] }, { after: 2, with: [{}] }, { after: 1, with: lost }), [[true, 'Checks failed in api #1'], [true, 'No word from GitHub about api #1'], [true, 'No word from GitHub about api #1']])
  assert.deepEqual([session.found.visibility.size, session.found.github.problem], [0, "GitHub didn't answer in time."])
})

test('keeps what GitHub said before when it does not answer, but nothing is ready because of that', async () => {
  const folder = manyRepos('api', 'web')
  const api = join(folder, 'api')
  git(api, 'switch', '-qc', 'login')
  const head = commit(api, { 'login.js': 'x\n' })
  const session = openSession(folder, { 'example/api': [pull({ branch: 'login', head, baseHead: git(api, 'rev-parse', 'main') })], 'example/web': [] })
  const { ask } = session.others
  const next = () => nextOf(session.found.changes[0]).title
  await session.look()
  await session.askGitHub()
  assert.equal(next(), 'api #1 is ready to merge')
  session.others.ask = async () => ({ repos: new Map(), missing: [], problem: "GitHub didn't answer in time." })
  await session.askGitHub({ isUrgent: true })
  assert.equal(session.found.changes[0].parts[0].pull.number, 1)
  assert.equal(session.found.github.problem, "GitHub didn't answer in time.")
  assert.equal(next(), 'No word from GitHub about api #1')
  // Somebody can have made one of them public in the meantime.
  assert.equal(session.found.visibility.get('example/api'), undefined)
  // It answers for one of them.
  session.others.ask = async (wanted) => ({ ...(await ask(wanted.filter(({ slug }) => slug === 'example/api'))), problem: "GitHub couldn't answer everything." })
  await session.askGitHub({ isUrgent: true })
  assert.equal(next(), 'api #1 is ready to merge')
  assert.deepEqual([...session.found.visibility], [['example/api', 'private']])
  session.others.ask = async () => { throw new Error('It speaks another language now.') }
  await session.askGitHub({ isUrgent: true })
  assert.equal(session.found.changes[0].parts[0].pull.number, 1)
  assert.equal(session.found.github.problem, "Couldn't read what GitHub answered. It speaks another language now.")
})
