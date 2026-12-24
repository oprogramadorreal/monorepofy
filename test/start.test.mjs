// Where work starts decides what's in it, and what an approval of it covers.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'
import { approvalOf, looseText, nextOf, notesOf, viewOf } from '../src/view.mjs'
import { commit, git, gitHub, linesOf, manyRepos, newFolder, newRepo, openSession, pull, push, saveRun, write } from './helpers.mjs'

/** A branch with one commit, which the reviewers approved. It started after a commit of somebody else. */
function newLogin() {
  const folder = manyRepos('api', 'web')
  const api = join(folder, 'api')
  const older = git(api, 'rev-parse', 'main')
  const main = commit(api, { 'theirs.js': 'x\n' })
  push(api, 'main')
  git(api, 'switch', '-qc', 'login')
  const head = commit(api, { 'login.js': 'x\n' })
  saveRun({ workspace: folder, status: 'approved', rounds: [{ number: 1, result: 'approved', commits: [{ repo: 'api', id: head, branch: 'login', base: main }] }] })
  return { folder, api, older, main, head }
}

/** What it says once GitHub has answered this about the branch, and which commits it says are new when somebody asks. */
async function seenWith(folder, about, commits = null) {
  const session = openSession(folder, { 'example/api': [pull({ branch: 'login', ...about })], 'example/web': [] }, { askCommits: async (some) => some.map(() => commits) })
  await session.look()
  await session.askGitHub()
  const [change] = session.found.changes
  const [part] = change.parts
  return { files: part.files.map(({ path }) => path), next: nextOf(change).title, approval: approvalOf(change).text, notes: notesOf(part, [part]).map(({ text }) => text) }
}

test("a pull request has everything that GitHub doesn't have in the other branch yet, whatever this computer has there", async () => {
  const { folder, older, main, head } = newLogin()
  // Somebody took that commit out of main again, and nobody fetched since.
  const both = { files: ['login.js', 'theirs.js'], next: 'api #1 is ready to merge', approval: "api has earlier commits that aren't part of it.", notes: ['Checks passed'] }
  assert.deepEqual(await seenWith(folder, { head, baseHead: older }), both)
  // Main has more on GitHub by now, and nobody fetched that. Then only GitHub can tell what's new.
  const moved = { head, baseHead: 'f'.repeat(40) }
  assert.deepEqual(await seenWith(folder, moved, [head]), { files: ['login.js'], next: 'api #1 is ready to merge', approval: 'Exactly as it is now.', notes: ['Checks passed'] })
  assert.deepEqual(await seenWith(folder, moved, [head, main]), both)
  assert.deepEqual(await seenWith(folder, moved), {
    files: ['login.js'], next: 'Fetch api', approval: 'api can have more than that.', notes: ["Can differ from the pull request, because the newest main isn't here yet", 'Checks passed']
  })
  // It ended, and what's here is still the best guess.
  assert.deepEqual((await seenWith(folder, { ...moved, state: 'merged' })).files, ['login.js'])
  assert.deepEqual((await seenWith(folder, { ...moved, state: 'merged' }, [head, main])).files, ['login.js', 'theirs.js'])
  // Everything is in main already, some other way.
  assert.deepEqual((await seenWith(folder, moved, [])).files, [])
})

test("as many commits aren't the same commits", async () => {
  const folder = manyRepos('api', 'web')
  const api = join(folder, 'api')
  // Two branches from the same place, and one that has both. The reviewers looked at what the first one doesn't have.
  git(api, 'switch', '-qc', 'first')
  const first = commit(api, { 'unreviewed.js': 'x\n' })
  git(api, 'switch', '-qc', 'login', 'main')
  const second = commit(api, { 'reviewed.js': 'x\n' })
  git(api, 'merge', '-q', '--no-edit', 'first')
  const head = git(api, 'rev-parse', 'HEAD')
  saveRun({ workspace: folder, status: 'approved', rounds: [{ number: 1, result: 'approved', commits: [{ repo: 'api', id: head, branch: 'login', base: first }] }] })
  // As somebody fetched it: main has the first one. On GitHub, it's the other way around by now.
  git(api, 'update-ref', 'refs/remotes/origin/main', first)
  const moved = { head, baseHead: 'f'.repeat(40) }
  assert.deepEqual((({ files, next, approval }) => ({ files, next, approval }))(await seenWith(folder, moved)), { files: ['reviewed.js'], next: 'Fetch api', approval: 'api can have more than that.' })
  assert.deepEqual((({ files, next, approval }) => ({ files, next, approval }))(await seenWith(folder, moved, [head, first])), { files: ['unreviewed.js'], next: 'api #1 is ready to merge', approval: "api has earlier commits that aren't part of it." })
  assert.deepEqual((({ files, next, approval }) => ({ files, next, approval }))(await seenWith(folder, moved, [head, second])), { files: ['reviewed.js'], next: 'api #1 is ready to merge', approval: 'Exactly as it is now.' })
  // Main has both of them, each on its own. Then Git has two places to compare with, and GitHub can take the other one.
  const mixed = { next: 'Look at api #1 on GitHub', approval: 'api can have more than that.', note: 'Can look different on GitHub, because it and main have parts of each other' }
  const said = async (...asked) => (({ next, approval, notes: [note] }) => ({ next, approval, note }))(await seenWith(folder, ...asked))
  assert.deepEqual(await said(moved, [head]), mixed)
  git(api, 'switch', '-qC', 'theirs', first)
  git(api, 'merge', '-q', '--no-edit', second)
  const both = git(api, 'rev-parse', 'HEAD')
  git(api, 'switch', '-q', 'login')
  assert.deepEqual(await said({ head, baseHead: both }), mixed)
})

test("what GitHub says about another commit doesn't make this one sure", async () => {
  const { folder, api, head } = newLogin()
  const moved = { head, baseHead: 'f'.repeat(40) }
  commit(api, { 'more.js': 'x\n' })
  const { files, notes } = await seenWith(folder, moved, [head])
  assert.deepEqual([files, notes.slice(0, 2)], [['login.js', 'more.js'], ['1 commit not in the pull request', "Can differ from the pull request, because the newest main isn't here yet"]])
  // This list doesn't fit to what's here, so it says nothing.
  git(api, 'reset', '-q', '--hard', head)
  for (const strange of [['e'.repeat(40)], [head, 'e'.repeat(40)]]) assert.equal((await seenWith(folder, moved, strange)).next, 'Fetch api')
})

test('asks GitHub for the new commits only where nobody can tell without it, and once', async () => {
  const { folder, api, main, head } = newLogin()
  const asked = []
  let answer = null
  let its = pull({ branch: 'login', head, baseHead: main })
  const session = openSession(folder, {}, {
    ask: async (wanted) => gitHub({ 'example/api': [its], 'example/web': [pull({ number: 2, branch: 'other', head: 'e'.repeat(40), baseHead: 'f'.repeat(40), from: 'example/web' })] })(wanted),
    askCommits: async (some) => {
      asked.push(some.map(({ repo, number, head: its, baseHead, state }) => [repo, number, its, baseHead, state]))
      if (answer === null) throw new Error('No connection')
      return some.map(() => answer)
    }
  })
  let now = Date.now()
  const again = async (more = {}) => {
    its = { ...its, ...more }
    await session.look({ now: (now += 100_000) })
    await session.askGitHub({ now })
    return nextOf(session.found.changes.find(({ parts: [{ repo }] }) => repo === 'api')).title
  }
  // The other branch is here, and in the other repository not even the pull request itself is.
  assert.deepEqual([await again(), asked], ['api #1 is ready to merge', []])
  const newer = 'f'.repeat(40)
  assert.deepEqual([await again({ baseHead: newer }), asked.splice(0)], ['Fetch api', [[['example/api', 1, head, newer, 'open']]]])
  answer = [head]
  assert.deepEqual([await again(), asked.splice(0).length], ['api #1 is ready to merge', 1])
  assert.deepEqual([await again(), asked], ['api #1 is ready to merge', []])
  assert.deepEqual([await again({ baseHead: 'd'.repeat(40) }), asked.splice(0).length], ['api #1 is ready to merge', 1])
  // Nobody needs the ones from before anymore.
  assert.equal(session.lists.size, 1)
  // Somebody fetches it, and then this computer can tell.
  assert.deepEqual([await again({ baseHead: main }), asked, session.lists.size], ['api #1 is ready to merge', [], 0])
  // On GitHub, somebody added something, and then it ended. Whether that's about the branch here is only a question while there is one.
  const theirs = 'c'.repeat(40)
  answer = [head, theirs]
  assert.deepEqual([await again({ head: theirs, state: 'merged', endedAt: now, mergedAs: 'b'.repeat(40) }), asked.splice(0)], ['Merged', [[['example/api', 1, theirs, main, 'merged']]]])
  assert.deepEqual([await again(), asked, session.lists.size], ['Merged', [], 1])
  git(api, 'switch', '-q', 'main')
  git(api, 'branch', '-qm', 'login', 'another')
  await session.look()
  await session.askGitHub({ isUrgent: true, now: (now += 100_000) })
  assert.deepEqual(asked, [])
})

test("from somebody's own copy, a pull request is compared with the original and not with the copy", async () => {
  const folder = manyRepos('api', 'web')
  const api = join(folder, 'api')
  const original = git(api, 'rev-parse', 'main')
  git(api, 'remote', 'set-url', 'origin', 'https://github.com/me/api.git')
  git(api, 'remote', 'add', 'upstream', 'https://github.com/example/api.git')
  git(api, 'update-ref', 'refs/remotes/upstream/main', original)
  // Their own main has something that the original never got.
  commit(api, { 'mine.js': 'x\n' })
  push(api, 'main')
  git(api, 'switch', '-qc', 'login')
  const head = commit(api, { 'login.js': 'x\n' })
  const session = openSession(folder, { 'me/api': [], 'example/api': [pull({ branch: 'login', head, from: 'me/api', baseHead: original })], 'example/web': [] })
  await session.look()
  await session.askGitHub()
  assert.deepEqual([linesOf(session.found), nextOf(session.found.changes[0]).title], [[['api login name login.js,mine.js in original']], 'api #1 is ready to merge'])
})

test("an approval isn't for what a pull request got by going into another branch", async () => {
  const { folder, api, older, main, head } = newLogin()
  const before = await seenWith(folder, { head, baseHead: main })
  assert.deepEqual([before.files, before.approval], [['login.js'], 'Exactly as it is now.'])
  git(api, 'update-ref', 'refs/remotes/origin/release', older)
  const after = await seenWith(folder, { head, into: 'release', baseHead: older })
  assert.deepEqual([after.files, after.approval], [['login.js', 'theirs.js'], "api has earlier commits that aren't part of it."])
})

test("without its commits here, an approval is only exact when GitHub says what else is in the pull request", async () => {
  // Git throws away what no branch has after a while, or somebody cloned the repository again.
  const folder = manyRepos('api', 'web')
  const [base, id, later] = ['b', 'c', 'd'].map((letter) => letter.repeat(40))
  saveRun({ workspace: folder, status: 'approved', rounds: [{ number: 1, result: 'approved', commits: [{ repo: 'api', id, branch: 'login', base }] }] })
  const baseHead = git(join(folder, 'api'), 'rev-parse', 'main')
  const said = async (...asked) => (({ next, approval }) => [next, approval])(await seenWith(folder, ...asked))
  assert.deepEqual(await said({ head: id, baseHead }), ['Fetch api', 'api can have more than that.'])
  assert.deepEqual(await said({ head: id, baseHead }, [id]), ['Fetch api', 'Exactly as it is now.'])
  assert.deepEqual(await said({ head: id, baseHead }, [id, base]), ['Fetch api', "api has earlier commits that aren't part of it."])
  assert.deepEqual(await said({ head: later, baseHead }, [later, id]), ['Fetch api', 'Codex approved an older version of api.'])
  assert.deepEqual(await said({ head: id, baseHead, state: 'merged', endedAt: Date.now() }), ['Merged', 'api can have more than that.'])
  // Nobody needs to know it about the others.
  const asked = []
  const pulls = [pull({ branch: 'login', head: id, baseHead }), pull({ number: 2, branch: 'other', head: later, baseHead })]
  const session = openSession(folder, { 'example/api': pulls, 'example/web': [] }, { askCommits: async (some) => some.map(({ number }) => (asked.push(number), null)) })
  await session.look()
  await session.askGitHub()
  assert.deepEqual(asked, [1])
})

test('after somebody merged a branch by hand and deleted it, an approval is only exact when Git wrote down what came along', async () => {
  const cases = { api: {}, docs: { hasEarlier: true }, web: { hasLater: true }, app: { isForward: true }, shop: { isForward: true, hasEarlier: true }, cart: { isForward: true, hasLater: true }, mail: { isFetched: true }, jobs: { isTwice: true } }
  const folder = manyRepos(...Object.keys(cases))
  for (const [name, { hasEarlier, hasLater, isForward, isFetched, isTwice }] of Object.entries(cases)) {
    const repo = join(folder, name)
    git(repo, 'switch', '-qc', name)
    if (hasEarlier) commit(repo, { 'earlier.js': 'x\n' })
    const base = git(repo, 'rev-parse', 'HEAD')
    const id = commit(repo, { 'feature.js': 'x\n' })
    if (hasLater) commit(repo, { 'later.js': 'x\n' })
    saveRun({ title: name, workspace: folder, status: 'approved', rounds: [{ number: 1, result: 'approved', commits: [{ repo: name, id, branch: name, base }] }] })
    git(repo, 'switch', '-q', 'main')
    if (!isForward) commit(repo, { 'theirs.js': 'x\n' })
    git(repo, 'merge', '-q', '--no-edit', name)
    if (isTwice) {
      git(repo, 'switch', '-q', name)
      commit(repo, { 'later.js': 'x\n' })
      git(repo, 'switch', '-q', 'main')
      git(repo, 'merge', '-q', '--no-edit', name)
    }
    git(repo, 'branch', '-qD', name)
    push(repo, 'main')
    if (isFetched) write(repo, '.git/logs/refs/heads/main', '')
  }
  const { changes } = await openSession(folder, Object.fromEntries(Object.keys(cases).map((name) => [`example/${name}`, []]))).look()
  const said = Object.fromEntries(changes.map((change) => [change.title, [nextOf(change).title, change.parts[0].files.map(({ path }) => path).join(), approvalOf(change).text]]))
  assert.deepEqual(said, {
    api: ['On main', 'feature.js', 'Exactly as it is now.'],
    docs: ['On main', 'earlier.js,feature.js', "docs has earlier commits that aren't part of it."],
    web: ['On main', 'feature.js,later.js', 'Codex approved an older version of web.'],
    app: ['On main', 'feature.js', 'Exactly as it is now.'],
    shop: ['On main', 'earlier.js,feature.js', "shop has earlier commits that aren't part of it."],
    cart: ['On main', 'feature.js,later.js', 'Codex approved an older version of cart.'],
    // Somebody merged it on another computer.
    mail: ['On main', 'feature.js', 'mail can have more than that.'],
    jobs: ['On main', 'feature.js', 'jobs can have more than that.']
  })
})

test("a pull request into a branch that isn't here is compared with another one, and says so", async () => {
  const { folder, api, older, main, head } = newLogin()
  const into = 'release/2'
  assert.deepEqual(await seenWith(folder, { head, into, baseHead: 'f'.repeat(40) }), {
    files: ['login.js'], next: 'Fetch api', approval: 'api can have more than that.', notes: ['Goes into release/2, not into main', "Can differ from the pull request, because the newest release/2 isn't here yet", 'Checks passed']
  })
  // Its newest commit is as good as its name.
  assert.deepEqual(await seenWith(folder, { head, into, baseHead: main }), { files: ['login.js'], next: 'api #1 is ready to merge', approval: 'Exactly as it is now.', notes: ['Goes into release/2, not into main', 'Checks passed'] })
  // As after a fetch, and there's more by now.
  git(api, 'update-ref', `refs/remotes/origin/${into}`, older)
  const fetched = await seenWith(folder, { head, into, baseHead: 'f'.repeat(40) })
  assert.deepEqual([fetched.files, fetched.next], [['login.js', 'theirs.js'], 'Fetch api'])
})

test("in a copy that is far behind the original, other people's commits aren't part of the work", async () => {
  const folder = manyRepos('api', 'web')
  const api = join(folder, 'api')
  git(api, 'remote', 'add', 'upstream', 'https://github.com/original/api.git')
  commit(api, { 'theirs.js': 'x\n' })
  git(api, 'update-ref', 'refs/remotes/upstream/main', 'refs/heads/main')
  const session = openSession(folder)
  const { changes, notOnABranch } = await session.look()
  assert.deepEqual([changes, notOnABranch], [[], []])
  git(api, 'switch', '-qc', 'login')
  commit(api, { 'mine.js': 'x\n' })
  assert.deepEqual(linesOf(await session.look()), [['api login name mine.js in original']])
})

test('nothing is loose on a branch that other work goes into after it was released', async () => {
  const folder = manyRepos('api', 'web')
  const api = join(folder, 'api')
  const start = git(api, 'rev-parse', 'main')
  git(api, 'switch', '-qc', 'develop')
  const head = commit(api, { 'released.js': 'x\n' })
  push(api, 'develop')
  git(api, 'update-ref', 'refs/remotes/origin/main', head)
  const session = openSession(folder, { 'example/api': [pull({ state: 'merged', branch: 'develop', head, baseHead: start })], 'example/web': [] })
  await session.look()
  await session.askGitHub()
  assert.deepEqual(session.found.notOnABranch, [])
  commit(api, { 'next.js': 'x\n' })
  const { notOnABranch: [part] } = await session.look()
  assert.deepEqual([looseText(part), part.files.map(({ path }) => path)], ['1 commit on develop', ['next.js']])
})

test('what a shared branch has from another one is not loose', async () => {
  const folder = manyRepos('api', 'web')
  const api = join(folder, 'api')
  push(api, 'main', 'release')
  git(api, 'switch', '-qc', 'develop')
  commit(api, { 'next.js': 'x\n' })
  push(api, 'develop')
  // Git lets it follow that one, and Orca writes down that it started there.
  git(api, 'switch', '-qc', 'release', 'origin/develop')
  const loose = async () => (await openSession(folder).look()).notOnABranch.map((part) => [looseText(part), part.into, part.files.map(({ path }) => path)])
  assert.deepEqual(await loose(), [])
  git(api, 'config', 'branch.release.base', 'refs/remotes/origin/develop')
  assert.deepEqual(await loose(), [])
  commit(api, { 'version.txt': '2\n' })
  assert.deepEqual(await loose(), [['1 commit on release', 'release', ['version.txt']]])
})

test("doesn't call everything new when nobody knows the main branch", async () => {
  const folder = newFolder('shop')
  for (const name of ['api', 'web']) newRepo(join(folder, name), { url: null })
  const api = join(folder, 'api')
  git(api, 'branch', '-m', 'main', 'primary')
  git(api, 'switch', '-qc', 'login')
  commit(api, { 'login.js': 'x\n' })
  const problems = ['Nobody here knows the main branch of api, so the commits on its other branches are left out.']
  const session = openSession(folder)
  assert.deepEqual(viewOf(await session.look()).problems, problems)
  write(api, 'form.js', 'x\n')
  const found = await session.look()
  assert.deepEqual([linesOf(found), viewOf(found).problems], [[['api login name form.js in original']], problems])
})
