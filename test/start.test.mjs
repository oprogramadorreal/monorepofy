// Where work starts decides what's in it, and what an approval of it covers.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'
import { approvalOf, looseText, nextOf, notesOf, viewOf } from '../src/view.mjs'
import { commit, git, linesOf, manyRepos, newFolder, newRepo, openSession, pull, push, saveRun, write } from './helpers.mjs'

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

/** What it says once GitHub has answered this about the branch. */
async function seenWith(folder, about) {
  const session = openSession(folder, { 'example/api': [pull({ branch: 'login', ...about })], 'example/web': [] })
  await session.look()
  await session.askGitHub()
  const [change] = session.found.changes
  const [part] = change.parts
  return { files: part.files.map(({ path }) => path), next: nextOf(change).title, approval: approvalOf(change).text, notes: notesOf(part, [part]).map(({ text }) => text) }
}

test("a pull request has everything that GitHub doesn't have in the other branch yet, whatever this computer has there", async () => {
  const { folder, older, main, head } = newLogin()
  // Somebody took that commit out of main again, and nobody fetched since.
  assert.deepEqual(await seenWith(folder, { head, baseHead: older, commits: 2 }), {
    files: ['login.js', 'theirs.js'], next: 'api #1 is ready to merge', approval: "api has earlier commits that aren't part of it.", notes: ['Checks passed']
  })
  // Main has more on GitHub by now. As long as the pull request has as many commits there as here, that makes no difference.
  const moved = { head, baseHead: 'f'.repeat(40) }
  assert.deepEqual(await seenWith(folder, { ...moved, commits: 1 }), { files: ['login.js'], next: 'api #1 is ready to merge', approval: 'Exactly as it is now.', notes: ['Checks passed'] })
  assert.deepEqual(await seenWith(folder, { ...moved, commits: 2 }), {
    files: ['login.js'], next: 'Fetch api', approval: 'api can have more than that.', notes: ["Can differ from the pull request, because the newest main isn't here yet", 'Checks passed']
  })
  assert.deepEqual((await seenWith(folder, { ...moved, commits: 1, state: 'merged' })).files, ['login.js'])
  assert.equal(main.length, 40)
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
  const session = openSession(folder, { 'me/api': [], 'example/api': [pull({ branch: 'login', head, from: 'me/api', baseHead: 'f'.repeat(40), commits: 2 })], 'example/web': [] })
  await session.look()
  await session.askGitHub()
  assert.deepEqual([linesOf(session.found), nextOf(session.found.changes[0]).title], [[['api login name login.js,mine.js in original']], 'api #1 is ready to merge'])
})

test("an approval isn't for what a pull request got by going into another branch", async () => {
  const { folder, api, older, main, head } = newLogin()
  const before = await seenWith(folder, { head, baseHead: main })
  assert.deepEqual([before.files, before.approval], [['login.js'], 'Exactly as it is now.'])
  git(api, 'update-ref', 'refs/remotes/origin/release', older)
  const after = await seenWith(folder, { head, into: 'release', baseHead: older, commits: 2 })
  assert.deepEqual([after.files, after.approval], [['login.js', 'theirs.js'], "api has earlier commits that aren't part of it."])
})

test("a pull request into a branch that isn't here is compared with another one, and says so", async () => {
  const { folder, api, older, main, head } = newLogin()
  const into = 'release/2'
  assert.deepEqual(await seenWith(folder, { head, into, baseHead: 'f'.repeat(40) }), {
    files: ['login.js'], next: 'Fetch api', approval: 'api can have more than that.', notes: ["Can differ from the pull request, because the newest release/2 isn't here yet", 'Checks passed']
  })
  // Its newest commit is as good as its name.
  assert.deepEqual(await seenWith(folder, { head, into, baseHead: main }), { files: ['login.js'], next: 'api #1 is ready to merge', approval: 'Exactly as it is now.', notes: ['Checks passed'] })
  // As after a fetch.
  git(api, 'update-ref', `refs/remotes/origin/${into}`, older)
  const fetched = await seenWith(folder, { head, into, baseHead: 'f'.repeat(40), commits: 2 })
  assert.deepEqual([fetched.files, fetched.next], [['login.js', 'theirs.js'], 'api #1 is ready to merge'])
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
