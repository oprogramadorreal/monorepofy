// Which pull request belongs to a branch: only one that comes from where that branch goes.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import test from 'node:test'
import { describe } from '../src/descriptions.mjs'
import { approvalOf, nextOf, notesOf, titleOf } from '../src/view.mjs'
import { commit, git, manyRepos, newTask, openSession, pull, saveRun, write } from './helpers.mjs'

const idOf = (repo, name) => git(repo, 'rev-parse', name)
const setRemote = (repo, remote, branch, commit) => git(repo, 'update-ref', `refs/remotes/${remote}/${branch}`, commit)
const follow = (repo, branch, remote, name = branch) => {
  git(repo, 'config', `branch.${branch}.remote`, remote)
  git(repo, 'config', `branch.${branch}.merge`, `refs/heads/${name}`)
}

/** Somebody's own copy of a repository is the usual remote, and the original has a branch called topic with one commit. */
function ownCopy() {
  const folder = manyRepos('api', 'web')
  const api = join(folder, 'api')
  git(api, 'remote', 'set-url', 'origin', 'https://github.com/me/api.git')
  git(api, 'remote', 'add', 'upstream', 'https://github.com/example/api.git')
  setRemote(api, 'upstream', 'main', 'main')
  git(api, 'switch', '-qc', 'topic')
  const theirs = commit(api, { 'theirs.js': 'x\n' })
  setRemote(api, 'upstream', 'topic', theirs)
  const number13 = pull({ number: 13, branch: 'topic', head: theirs, baseHead: idOf(api, 'main'), isOwn: false })
  return { folder, api, theirs, number13 }
}

/** One repository for everybody, and a branch in it that somebody else has a pull request for. */
function oneForAll() {
  const folder = manyRepos('api', 'web')
  const api = join(folder, 'api')
  git(api, 'switch', '-qc', 'topic')
  const theirs = commit(api, { 'theirs.js': 'x\n' })
  setRemote(api, 'origin', 'topic', theirs)
  git(api, 'switch', '-q', 'main')
  git(api, 'branch', '-qD', 'topic')
  const number13 = pull({ number: 13, branch: 'topic', head: theirs, baseHead: idOf(api, 'main'), isOwn: false })
  return { folder, api, theirs, number13 }
}

/** For a branch with work on it: its pull request, where it's pushed, and what comes next. */
function lineOf(change) {
  const [{ branch, pull: its, pushed, isAway }] = change.parts
  const where = isAway ? 'not here' : pushed ? `on ${pushed.remote}/${pushed.name}` : 'not pushed'
  return `${branch}: ${its ? `#${its.number}` : 'none'}, ${where}, ${nextOf(change).title}`
}

/** The same for every branch. */
async function see(folder, pulls) {
  const session = openSession(folder, { 'me/api': [], 'example/api': pulls, 'example/web': [] })
  await session.look()
  await session.askGitHub()
  return session.found.changes.map(lineOf).sort()
}

/**
 * The same, with #13 opened by somebody else and by the person. Nobody asks GitHub about a branch that isn't here, and
 * then it only names the second one.
 */
async function seeBoth(folder, pulls) {
  const by = (isOwn) => pulls.map((item) => (item.number === 13 ? { ...item, isOwn } : item))
  return { theirs: await see(folder, by(false)), own: await see(folder, by(true)) }
}

test("somebody else's pull request from the original isn't the one of a branch in somebody's own copy", async () => {
  const { folder, api, number13 } = ownCopy()
  const mine = commit(api, { 'mine.js': 'x\n' })
  // Nobody pushed it yet, and nothing says where it goes. It has more than the pull request.
  assert.deepEqual(await see(folder, [number13]), ['topic: none, on upstream/topic, Open a pull request for api'])
  setRemote(api, 'origin', 'topic', mine)
  const none = ['topic: none, on origin/topic, Open a pull request for api']
  assert.deepEqual(await see(folder, [number13]), none)
  follow(api, 'topic', 'origin')
  assert.deepEqual(await see(folder, [number13]), none)
  // Their own ones count, wherever the other one is in the list.
  const number5 = pull({ number: 5, branch: 'topic', head: mine, baseHead: idOf(api, 'main'), from: 'me/api' })
  assert.deepEqual(await see(folder, [number13, number5]), ['topic: #5, on origin/topic, api #5 is ready to merge'])
  // This computer never saw what's in the copy, or somebody deleted it there. It still goes there.
  git(api, 'update-ref', '-d', 'refs/remotes/origin/topic')
  assert.deepEqual(await see(folder, [number13]), ['topic: none, not pushed, Open a pull request for api'])
})

test('when the same work is somewhere else too, the pull request from where it goes counts first', async () => {
  const { folder, api, number13 } = ownCopy()
  const mine = commit(api, { 'mine.js': 'x\n' })
  follow(api, 'topic', 'origin')
  setRemote(api, 'upstream', 'topic', mine)
  const theirs = { ...number13, head: 'f'.repeat(40) }
  const number5 = pull({ number: 5, branch: 'topic', head: mine, baseHead: idOf(api, 'main'), from: 'me/api', isOwn: true })
  // It was merged, and then somebody deleted the branch in the copy.
  assert.deepEqual(await see(folder, [theirs, { ...number5, state: 'merged', endedAt: 5000 }]), ['topic: #5, on upstream/topic, Merged'])
  assert.deepEqual(await see(folder, [theirs, number5]), ['topic: #5, on upstream/topic, api #5 is ready to merge'])
  // Without one from there, this is where all of it is.
  assert.deepEqual(await see(folder, [theirs]), ['topic: #13, on upstream/topic, Fetch api'])
  // Somebody goes on. As long as nobody has that, it's still the work from the copy, and then it's theirs.
  const more = commit(api, { 'more.js': 'x\n' })
  assert.deepEqual(await see(folder, [theirs, number5]), ['topic: #5, not pushed, Push api'])
  setRemote(api, 'upstream', 'topic', more)
  assert.deepEqual(await see(folder, [{ ...theirs, head: more }, number5]), ['topic: #13, on upstream/topic, api #13 is ready to merge', 'topic: #5, not here, api #5 is ready to merge'])
})

test('what went into another branch under a name of its own can go on there', async () => {
  const { folder, api, theirs, number13 } = oneForAll()
  git(api, 'switch', '-qc', 'part-2', 'origin/topic')
  const head = commit(api, { 'part-2.js': 'x\n' })
  setRemote(api, 'origin', 'topic', head)
  const number14 = pull({ number: 14, branch: 'part-2', into: 'topic', head, baseHead: theirs, state: 'merged', endedAt: 5 })
  const lines = async (...pulls) => (await see(folder, pulls)).filter((line) => line.startsWith('part-2'))
  assert.deepEqual(await lines({ ...number13, head }, number14), ['part-2: #14, on origin/topic, api #14 is only in topic'])
  // The next commit goes right into the other branch.
  const more = commit(api, { 'more.js': 'x\n' })
  setRemote(api, 'origin', 'topic', more)
  assert.deepEqual(await lines({ ...number13, head: more }, number14), ['part-2: #13, on origin/topic, api #13 is ready to merge'])
})

test('what was only made to look at stays with its pull request until somebody goes on somewhere else', async () => {
  const { folder, api, theirs, number13 } = ownCopy()
  // As `git switch topic` leaves it, when only the original has one.
  git(api, 'switch', '-q', 'main')
  git(api, 'branch', '-qD', 'topic')
  git(api, 'switch', '-qc', 'topic', '--track', 'upstream/topic')
  assert.deepEqual(await see(folder, [number13]), ['topic: #13, on upstream/topic, api #13 is ready to merge'])
  // Git would push it there, also what's new.
  commit(api, { 'mine.js': 'x\n' })
  assert.deepEqual(await see(folder, [number13]), ['topic: #13, on upstream/topic, Push api'])
  // But not when somebody said that everything goes to their own copy, or this branch.
  for (const key of ['remote.pushDefault', 'branch.topic.pushRemote']) {
    git(api, 'config', key, 'origin')
    assert.deepEqual(await see(folder, [number13]), ['topic: none, not pushed, Open a pull request for api'])
    git(api, 'config', '--unset', key)
  }
  git(api, 'config', 'remote.pushDefault', 'origin')
  git(api, 'reset', '-q', '--hard', theirs)
  assert.deepEqual(await see(folder, [number13]), ['topic: #13, on upstream/topic, api #13 is ready to merge'])
  // Or when it's in their own copy already, and it stays there after another commit.
  git(api, 'config', '--unset', 'remote.pushDefault')
  setRemote(api, 'origin', 'topic', commit(api, { 'mine.js': 'x\n' }))
  assert.deepEqual(await see(folder, [number13]), ['topic: none, on origin/topic, Open a pull request for api'])
  commit(api, { 'more.js': 'x\n' })
  assert.deepEqual(await see(folder, [number13]), ['topic: none, on origin/topic, Open a pull request for api'])
})

test('what somebody else made is something new once it was written again here, unless it goes back to them', async () => {
  const { folder, api, theirs, number13 } = ownCopy()
  const startAgain = (...how) => {
    git(api, 'switch', '-q', 'main')
    git(api, 'branch', '-qD', 'topic')
    git(api, 'switch', '-qc', 'topic', ...how, theirs)
    git(api, 'commit', '-q', '--amend', '-m', 'Say it in another way')
  }
  const none = ['topic: none, not pushed, Open a pull request for api']
  startAgain()
  assert.deepEqual(await see(folder, [number13]), none)
  // Git would push it there.
  follow(api, 'topic', 'upstream')
  assert.deepEqual(await see(folder, [number13]), ['topic: #13, on upstream/topic, Push api'])
  // And now it wouldn't, also when an older version of it is where it goes.
  git(api, 'config', 'remote.pushDefault', 'origin')
  assert.deepEqual(await see(folder, [number13]), none)
  setRemote(api, 'origin', 'topic', idOf(api, 'main'))
  assert.deepEqual(await see(folder, [number13]), ['topic: none, on origin/topic, Open a pull request for api'])
  // But what somebody made here and pushed there is theirs, whatever they do with it later.
  git(api, 'update-ref', '-d', 'refs/remotes/origin/topic')
  setRemote(api, 'upstream', 'topic', idOf(api, 'topic'))
  git(api, 'commit', '-q', '--amend', '-m', 'Say it in a third way')
  assert.deepEqual(await see(folder, [{ ...number13, head: idOf(api, 'upstream/topic') }]), ['topic: #13, on upstream/topic, Push api'])
})

test("a task's own branch goes where Git pushes it, also when it's called like a shared one", async () => {
  const { folder, api, theirs } = oneForAll()
  git(api, 'remote', 'add', 'me', 'https://github.com/me/api.git')
  const task = newTask(folder, 'develop', ['api', 'web'])
  const head = commit(join(task, 'api'), { 'mine.js': 'x\n' })
  // Somebody else has another one with this name, and Git only reads from there.
  setRemote(api, 'me', 'develop', theirs)
  follow(api, 'develop', 'me')
  git(api, 'config', 'remote.pushDefault', 'origin')
  const about = { branch: 'develop', baseHead: idOf(api, 'main') }
  const number5 = pull({ ...about, number: 5, head: theirs, from: 'me/api', isOwn: false })
  assert.deepEqual(await see(task, [number5]), ['develop: none, not pushed, Open a pull request for api'])
  // A program opened this one for what somebody pushed from here.
  setRemote(api, 'origin', 'develop', head)
  const number6 = pull({ ...about, number: 6, head, isOwn: false })
  assert.deepEqual(await see(task, [number5, number6]), ['develop: #6, on origin/develop, api #6 is ready to merge'])
  commit(join(task, 'api'), { 'more.js': 'x\n' })
  assert.deepEqual(await see(task, [number5, number6]), ['develop: #6, on origin/develop, Push api'])
  // Orca sets nothing, and then it goes to the usual remote.
  for (const key of ['remote.pushDefault', 'branch.develop.remote', 'branch.develop.merge']) git(api, 'config', '--unset', key)
  assert.deepEqual(await see(task, [number5, number6]), ['develop: #6, on origin/develop, Push api'])
})

test('without a word about where a branch goes, only the same work counts', async () => {
  const { folder, api, theirs, number13 } = ownCopy()
  const head = commit(api, { 'mine.js': 'x\n' })
  git(api, 'update-ref', '-d', 'refs/remotes/upstream/topic')
  // Somebody else's has less than this, and nobody should push to that one.
  assert.deepEqual(await see(folder, [number13]), ['topic: none, not pushed, Open a pull request for api'])
  assert.deepEqual(await see(folder, [{ ...number13, isOwn: true }]), ['topic: #13, not pushed, Push api'])
  assert.deepEqual(await see(folder, [{ ...number13, head }]), ['topic: #13, not pushed, api #13 is ready to merge'])
  git(api, 'reset', '-q', '--hard', theirs)
  assert.deepEqual(await see(folder, [{ ...number13, head }]), ['topic: #13, not pushed, Pull api'])
})

test('a branch on top of another one is not the one that the other one was made for', async () => {
  const { folder, api, theirs, number13 } = oneForAll()
  // Git lets it follow the other one by itself.
  git(api, 'switch', '-qc', 'part-2', 'origin/topic')
  commit(api, { 'part-2.js': 'x\n' })
  const other = 'topic: #13, not here, api #13 is ready to merge'
  const next = (line, about = other) => ({ theirs: [line], own: [line, about] })
  // Until it's pushed, nobody knows whether it's something new or belongs to that one.
  assert.deepEqual(await seeBoth(folder, [number13]), next('part-2: none, not pushed, Open a pull request for api', "topic: #13, not here, Not everything here is in api #13"))
  const pushed = idOf(api, 'part-2')
  setRemote(api, 'origin', 'part-2', pushed)
  assert.deepEqual(await seeBoth(folder, [number13]), next('part-2: none, on origin/part-2, Open a pull request for api'))
  // It was merged into the other one, and then its branch was deleted on GitHub.
  git(api, 'update-ref', '-d', 'refs/remotes/origin/part-2')
  setRemote(api, 'origin', 'topic', pushed)
  const number14 = pull({ number: 14, branch: 'part-2', into: 'topic', head: pushed, baseHead: theirs, state: 'merged', endedAt: 5 })
  // Now somebody asks about the other one too.
  const both = ['part-2: #14, on origin/topic, api #14 is only in topic', other]
  assert.deepEqual(await seeBoth(folder, [{ ...number13, head: pushed }, number14]), { theirs: both, own: both })
  // Nobody did anything on this one yet, and the other one is here too.
  git(api, 'branch', '-q', 'topic', 'origin/topic')
  git(api, 'branch', '-q', 'part-3', 'origin/topic')
  assert.deepEqual((await see(folder, [{ ...number13, head: pushed }, number14]))[1], 'part-3: none, not pushed, Open a pull request for api')
})

test('a branch can have another name on the remote', async () => {
  const { folder, api, number13 } = oneForAll()
  git(api, 'switch', '-qc', 'mine', 'origin/topic')
  assert.deepEqual(await see(folder, [number13]), ['mine: #13, on origin/topic, api #13 is ready to merge'])
  // There's more in the pull request by now, and nobody fetched it.
  assert.deepEqual(await see(folder, [{ ...number13, head: 'f'.repeat(40) }]), ['mine: #13, on origin/topic, Fetch api'])
  // Until it's pushed there for the first time, it could go somewhere else.
  const head = commit(api, { 'mine.js': 'x\n' })
  const line = 'mine: none, not pushed, Open a pull request for api'
  assert.deepEqual(await seeBoth(folder, [number13]), { theirs: [line], own: [line, "topic: #13, not here, Not everything here is in api #13"] })
  // Unless Git pushes it there, whatever its name is. The settings for that can be for every repository.
  for (const setting of [['push.default', 'upstream'], ['push.default', 'tracking'], ['--global', 'push.default', 'upstream'], ['remote.origin.push', 'refs/heads/mine:refs/heads/topic']]) {
    git(api, 'config', ...setting)
    assert.deepEqual(await seeBoth(folder, [number13]), { theirs: ['mine: #13, on origin/topic, Push api'], own: ['mine: #13, on origin/topic, Push api'] }, String(setting))
    git(api, 'config', '--unset', ...setting.slice(0, -1))
  }
  setRemote(api, 'origin', 'topic', head)
  assert.deepEqual(await see(folder, [{ ...number13, head }]), ['mine: #13, on origin/topic, api #13 is ready to merge'])
  git(api, 'commit', '-q', '--amend', '-m', 'Say it in another way')
  assert.deepEqual(await see(folder, [{ ...number13, head }]), ['mine: #13, on origin/topic, Push api'])
  // Git takes the settings along.
  git(api, 'branch', '-m', 'mine', 'renamed')
  assert.deepEqual(await see(folder, [{ ...number13, head }]), ['renamed: #13, on origin/topic, Push api'])
})

test('a branch with another name on the remote stays with its pull request after the merge', async () => {
  const { folder, api } = oneForAll()
  const start = idOf(api, 'main')
  git(api, 'switch', '-qc', 'mine')
  const head = commit(api, { 'mine.js': 'x\n' })
  follow(api, 'mine', 'origin', 'topic')
  setRemote(api, 'origin', 'topic', head)
  // It's in develop by now, so everybody has its commits. Next, it goes into main.
  git(api, 'switch', '-q', '--detach', start)
  git(api, 'merge', '-q', '--no-ff', '--no-edit', head)
  setRemote(api, 'origin', 'develop', 'HEAD')
  git(api, 'switch', '-q', 'mine')
  const merged = pull({ number: 13, branch: 'topic', head, baseHead: start, into: 'develop', state: 'merged', endedAt: Date.now(), mergedAs: idOf(api, 'origin/develop') })
  const open = pull({ number: 14, branch: 'topic', head, baseHead: start, updatedAt: 2000 })
  assert.deepEqual(await see(folder, [merged, open]), ['mine: #14, on origin/topic, api #14 is ready to merge'])
  const more = commit(api, { 'more.js': 'x\n' })
  assert.deepEqual(await see(folder, [merged, open]), ['mine: #14, on origin/topic, Push api'])
  // Its branch is gone from the remote after the merge into main, and that was with one new commit for all of it.
  git(api, 'update-ref', '-d', 'refs/remotes/origin/topic')
  const all = { ...open, head: more, state: 'merged', endedAt: Date.now(), isOwn: false }
  assert.deepEqual(await see(folder, [merged, all]), ['mine: #14, not pushed, Merged'])
  // Somebody else made another branch from it, which follows the same one.
  git(api, 'switch', '-qc', 'next', more)
  follow(api, 'next', 'origin', 'topic')
  commit(api, { 'next.js': 'x\n' })
  assert.deepEqual(await see(folder, [merged, all]), ['mine: #14, not pushed, Merged', 'next: none, not pushed, Open a pull request for api'])
})

test("a pull request doesn't look ready while a branch that follows it has something else", async () => {
  const { folder, api, theirs, number13 } = oneForAll()
  const web = join(folder, 'web')
  git(api, 'switch', '-qc', 'mine', 'origin/topic')
  git(web, 'switch', '-qc', 'mine')
  commit(web, { 'web.js': 'x\n' })
  await describe({ title: 'Add a login', repositories: [{ name: 'web' }, { name: 'api', after: ['web'] }] }, { folder, task: null, by: 'Claude', checkouts: new Map(['api', 'web'].map((name) => [name, { branch: 'mine', isLoose: false }])) })
  const said = async () => {
    const session = openSession(folder, { 'example/api': [{ ...number13, isOwn: true }], 'example/web': [] })
    await session.look()
    await session.askGitHub()
    return session.found.changes.map((change) => [titleOf(change), nextOf(change).title, approvalOf(change)?.text ?? null])
  }
  assert.deepEqual(await said(), [['Add a login', 'Open a pull request for web', null]])
  // Somebody corrects it here, and that's what the reviewers approve. Git doesn't say where it goes.
  const [id, base] = [commit(api, { 'theirs.js': 'y\n' }), idOf(api, 'main')]
  saveRun({ workspace: folder, status: 'approved', rounds: [{ number: 1, result: 'approved', commits: [{ repo: 'api', branch: 'mine', id, base }, { repo: 'web', branch: 'mine', id: idOf(web, 'mine'), base: idOf(web, 'main') }] }] })
  const more = [['Add a login', 'Open 2 pull requests', 'Exactly as it is now.'], ['A pull request', 'Not everything here is in api #13', null]]
  assert.deepEqual(await said(), more)
  // It's the same when somebody only wrote what's there again, also with nothing but other words.
  git(api, 'reset', '-q', '--soft', 'main')
  git(api, 'commit', '-qm', 'All of it')
  assert.equal((await said())[1][1], more[1][1])
  git(api, 'reset', '-q', '--hard', theirs)
  git(api, 'commit', '-q', '--amend', '-m', 'In other words')
  assert.equal((await said())[1][1], more[1][1])
  // What everybody has isn't anything that belongs in there.
  git(api, 'reset', '-q', '--hard', 'main')
  assert.equal((await said())[1][1], 'api #13 is ready to merge')
  // With this setting, Git pushes it there.
  git(api, 'reset', '-q', '--hard', id)
  assert.deepEqual(await said(), more)
  git(api, 'config', 'push.default', 'upstream')
  assert.deepEqual(await said(), [['Add a login', 'Open a pull request for web', "The pull request of api doesn't have all of it yet."]])
})

test('what an agent said about a pull request still counts when somebody writes it again here', async () => {
  const { folder, api, theirs, number13 } = oneForAll()
  const web = join(folder, 'web')
  git(api, 'switch', '-qc', 'mine', 'origin/topic')
  git(web, 'switch', '-qc', 'mine')
  commit(web, { 'web.js': 'x\n' })
  const later = (() => {
    git(api, 'switch', '-q', '--detach')
    const id = commit(api, { 'theirs.js': 'for everybody\n' })
    git(api, 'switch', '-q', 'mine')
    return id
  })()
  let its = { ...number13, isOwn: true }
  const see = async () => {
    const session = openSession(folder, { 'example/api': [its], 'example/web': [] })
    await session.look()
    await session.askGitHub()
    return session.found.changes.map((change) => `${titleOf(change)}: ${nextOf(change).title}`)
  }
  // It was the same as the pull request at that time, and that one has another name.
  await describe({ title: 'Add a login', repositories: [{ name: 'web' }, { name: 'api', after: ['web'] }] }, { folder, task: null, by: 'Claude', checkouts: new Map([['api', { branch: 'mine', isLoose: false, goesTo: 'topic' }], ['web', { branch: 'mine', isLoose: false }]]) })
  const together = ['Add a login: Open a pull request for web']
  assert.deepEqual(await see(), together)
  git(api, 'commit', '-q', '--amend', '-m', 'In other words')
  assert.deepEqual(await see(), together)
  // Git can forget that one belongs to the other, or somebody lets it follow something else.
  git(api, 'branch', '--unset-upstream')
  assert.deepEqual(await see(), together)
  setRemote(api, 'origin', 'else', 'main')
  git(api, 'branch', '-q', '-u', 'origin/else')
  assert.deepEqual(await see(), together)
  // What's here can also be older than what's in the pull request by now, and it can have its own name on the remote.
  its = { ...its, head: later }
  setRemote(api, 'origin', 'topic', later)
  assert.deepEqual(await see(), together)
  setRemote(api, 'origin', 'mine', idOf(api, 'mine'))
  assert.deepEqual(await see(), together)
  // Something new can be for another pull request. But what goes before this one is still what the agent said.
  const apart = ['Add a login: Open 2 pull requests', 'A pull request: api #13 waits for web']
  commit(api, { 'mine.js': 'x\n' })
  assert.deepEqual(await see(), apart)
  setRemote(api, 'origin', 'mine', idOf(api, 'mine'))
  assert.deepEqual(await see(), apart)
})

test('a branch that somebody pushed under another name still belongs to the pull request from there', async () => {
  const folder = manyRepos('api', 'web')
  const api = join(folder, 'api')
  const main = idOf(api, 'main')
  /** What Git leaves behind when somebody pushes with "git push origin HEAD:name". */
  const send = (name) => git(api, 'update-ref', '-m', 'update by push', '--create-reflog', `refs/remotes/origin/${name}`, 'HEAD')
  git(api, 'switch', '-qc', 'silly-name')
  const head = commit(api, { 'api.js': 'x\n' })
  send('cancel')
  const pulls = [pull({ number: 5, branch: 'cancel', head, baseHead: main })]
  const session = openSession(folder, { 'example/api': pulls, 'example/web': [] })
  const now = async () => {
    await session.look()
    await session.askGitHub({ isUrgent: true })
    const { changes, standings } = session.found
    const lines = changes.map(lineOf).sort()
    assert.deepEqual(await see(folder, pulls), lines, 'after a restart')
    return [...lines, standings.find(({ repo }) => repo === 'api').namesake?.name ?? null]
  }
  assert.deepEqual(await now(), ['silly-name: #5, on origin/cancel, api #5 is ready to merge', 'cancel'])
  // Later, somebody gets what's there to look at it, also with the same name.
  for (const other of ['review', 'cancel']) {
    const date = `${Math.round(Date.now() / 1000) + 60} +0000`
    execFileSync('git', ['switch', '-qc', other, '--track', 'origin/cancel'], { cwd: api, env: { ...process.env, GIT_COMMITTER_DATE: date } })
    git(api, 'switch', '-q', 'silly-name')
    assert.match((await now())[0], /^(cancel|review|silly-name): #5, on origin\/cancel, api #5 is ready to merge$/)
    git(api, 'commit', '-q', '--allow-empty', '-m', 'More')
    assert.deepEqual((await now()).slice(-2), ['silly-name: #5, on origin/cancel, Push api', 'cancel'])
    git(api, 'reset', '-q', '--hard', head)
    git(api, 'branch', '-qD', other)
  }
  commit(api, { 'more.js': 'x\n' })
  assert.deepEqual(await now(), ['silly-name: #5, on origin/cancel, Push api', 'cancel'])
  git(api, 'reset', '-q', '--soft', main)
  const again = commit(api, {}, 'All of it')
  assert.deepEqual(await now(), ['silly-name: #5, on origin/cancel, Push api', 'cancel'])
  // What was pushed last can also be what somebody got from main.
  git(api, 'switch', '-q', '--detach', main)
  const news = commit(api, { 'news.js': 'x\n' })
  git(api, 'switch', '-q', 'silly-name')
  git(api, 'merge', '-q', '--no-edit', news)
  send('cancel')
  pulls[0].head = idOf(api, 'HEAD')
  assert.deepEqual(await now(), ['silly-name: #5, on origin/cancel, api #5 is ready to merge', 'cancel'])
  git(api, 'reset', '-q', '--hard', head)
  send('cancel')
  // Somebody pressed "Update branch" on GitHub, and then it was fetched.
  git(api, 'switch', '-q', '--detach', main)
  setRemote(api, 'origin', 'main', commit(api, { 'main.js': 'x\n' }))
  git(api, 'merge', '-q', '--no-edit', head)
  const updated = idOf(api, 'HEAD')
  setRemote(api, 'origin', 'cancel', updated)
  git(api, 'switch', '-q', 'silly-name')
  git(api, 'reset', '-q', '--hard', head)
  Object.assign(pulls[0], { head: updated, baseHead: idOf(api, 'origin/main') })
  assert.deepEqual(await now(), ['silly-name: #5, on origin/cancel, Pull api', 'cancel'])
  // On GitHub, somebody can also write it again.
  git(api, 'switch', '-q', '--detach', 'origin/main')
  git(api, 'cherry-pick', head)
  const rebased = idOf(api, 'HEAD')
  setRemote(api, 'origin', 'cancel', rebased)
  git(api, 'switch', '-q', 'silly-name')
  pulls[0].head = rebased
  assert.deepEqual(await now(), ['silly-name: #5, not pushed, Push api', 'cancel'])
  // It can have its own name there too by now. That's still the same one, until there's more in it.
  setRemote(api, 'origin', 'cancel', head)
  Object.assign(pulls[0], { head, baseHead: main })
  send('silly-name')
  assert.deepEqual(await now(), ['silly-name: #5, on origin/silly-name, api #5 is ready to merge', 'silly-name'])
  git(api, 'reset', '-q', '--hard', again)
  commit(api, { 'more.js': 'y\n' })
  send('silly-name')
  assert.deepEqual(await now(), ['cancel: #5, not here, Not everything here is in api #5', 'silly-name: none, on origin/silly-name, Open a pull request for api', 'silly-name'])
  // A new branch from there that has a name of its own on the remote takes nothing away from this one.
  git(api, 'update-ref', '-d', 'refs/remotes/origin/silly-name')
  git(api, 'reset', '-q', '--hard', head)
  git(api, 'switch', '-qc', 'on-top')
  commit(api, { 'top.js': 'x\n' })
  send('top')
  const [ready, top] = ['silly-name: #5, on origin/cancel, api #5 is ready to merge', 'on-top: none, on origin/top, Open a pull request for api']
  assert.deepEqual(await now(), [top, ready, 'top'])
  git(api, 'update-ref', '-m', 'update by push', 'refs/remotes/origin/top', head)
  follow(api, 'on-top', 'origin', 'top')
  assert.deepEqual((await now()).slice(0, 2), ['on-top: none, not pushed, Open a pull request for api', ready])
  git(api, 'switch', '-q', 'silly-name')
  git(api, 'branch', '-qD', 'on-top')
  git(api, 'update-ref', '-d', 'refs/remotes/origin/top')
  // After the merge, nobody can tell anymore once Git has forgotten what was on the remote.
  Object.assign(pulls[0], { state: 'merged', endedAt: Date.now() })
  assert.deepEqual(await now(), ['silly-name: #5, on origin/cancel, Merged', 'cancel'])
  git(api, 'update-ref', '-d', 'refs/remotes/origin/cancel')
  assert.deepEqual(await now(), ['silly-name: none, not pushed, Open a pull request for api', null])
})

test('one branch can go to several places, and what is only merged there belongs to somebody else', async () => {
  const folder = manyRepos('api', 'web')
  const api = join(folder, 'api')
  const main = idOf(api, 'main')
  const send = (name) => git(api, 'update-ref', '-m', 'update by push', '--create-reflog', `refs/remotes/origin/${name}`, 'HEAD')
  const from = (number, branch, more) => pull({ number, title: branch, branch, head: idOf(api, `origin/${branch}`), baseHead: main, ...more })
  // Somebody sends each commit to a pull request of its own.
  git(api, 'switch', '-qc', 'work')
  commit(api, { 'one.js': 'x\n' })
  send('part-1')
  commit(api, { 'two.js': 'x\n' })
  send('part-2')
  const pulls = [from(1, 'part-1'), from(2, 'part-2', { into: 'part-1', baseHead: idOf(api, 'origin/part-1') })]
  const both = ['part-1: #1, not here, api #1 is ready to merge', 'work: #2, on origin/part-2, api #2 is ready to merge']
  assert.deepEqual(await see(folder, pulls), both)
  // It's the same while nobody is on a branch.
  git(api, 'switch', '-q', '--detach')
  assert.deepEqual(await see(folder, pulls), both)
  // What somebody merged into another branch went there with that one. In a shared one, it's also nothing new anymore.
  git(api, 'switch', '-qc', 'login', 'main')
  commit(api, { 'login.js': 'x\n' })
  const mergeInto = (name) => {
    git(api, 'switch', '-qc', name, 'main')
    git(api, 'merge', '-q', '--ff-only', 'login')
    send(name)
    git(api, 'switch', '-q', 'login')
  }
  mergeInto('next-release')
  const [release, work] = ['next-release: #3, on origin/next-release, api #3 is ready to merge', 'work: none, on origin/part-2, Open a pull request for api']
  assert.deepEqual(await see(folder, [from(3, 'next-release')]), ['login: none, not pushed, Open a pull request for api', release, work])
  mergeInto('develop')
  assert.deepEqual(await see(folder, [from(3, 'next-release'), from(4, 'develop')]), ['develop: #4, not here, api #4 is ready to merge', release, work])
})

test('Git can push a branch to one that it does not follow', async (t) => {
  const { folder, api, theirs, number13 } = oneForAll()
  git(api, 'switch', '-qc', 'mine', '--no-track', theirs)
  commit(api, { 'mine.js': 'x\n' })
  const split = { theirs: ['mine: none, not pushed, Open a pull request for api'], own: ['mine: none, not pushed, Open a pull request for api', 'topic: #13, not here, api #13 is ready to merge'] }
  const same = (line) => ({ theirs: [line], own: [line] })
  assert.deepEqual(await seeBoth(folder, [number13]), split)
  // Somebody can say so for this repository, in another file, or for all of them. Nobody notices the last one right away.
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const other = write(folder, 'more.gitconfig', '[remote "origin"]\n\tpush = refs/heads/mine:refs/heads/topic\n')
  for (const setting of [['remote.origin.push', 'refs/heads/mine:refs/heads/topic'], ['include.path', other], ['--global', 'remote.origin.push', 'refs/heads/mine:refs/heads/topic'], ['--global', `includeIf.gitdir/i:${folder.replaceAll('\\', '/')}/.path`, other]]) {
    git(api, 'config', ...setting)
    t.mock.timers.tick(61_000)
    assert.deepEqual(await seeBoth(folder, [number13]), same('mine: #13, on origin/topic, Push api'), String(setting))
    git(api, 'config', '--unset', ...setting.slice(0, -1))
    t.mock.timers.tick(61_000)
    assert.deepEqual(await seeBoth(folder, [number13]), split)
  }
  git(api, 'config', 'remote.origin.push', 'refs/heads/mine:refs/heads/topic')
  // It's the same for one that follows another one, or that's called like one that everybody works on.
  follow(api, 'mine', 'origin', 'main')
  assert.deepEqual(await seeBoth(folder, [number13]), same('mine: #13, on origin/topic, Push api'))
  git(api, 'branch', '-m', 'dev')
  git(api, 'config', 'remote.origin.push', 'refs/heads/dev:refs/heads/topic')
  assert.deepEqual(await see(folder, [{ ...number13, isOwn: true }]), ['topic: #13, not here, Not everything here is in api #13'])
  // A rule can be for every branch, and then the main one is still where it was.
  git(api, 'branch', '-m', 'login')
  git(api, 'config', 'remote.origin.push', 'refs/heads/*:refs/heads/me/*')
  assert.deepEqual(await see(folder, [number13]), ['login: none, not pushed, Open a pull request for api'])
  const head = idOf(api, 'login')
  setRemote(api, 'origin', 'me/login', head)
  const number20 = pull({ number: 20, branch: 'me/login', head, baseHead: idOf(api, 'main') })
  assert.deepEqual(await see(folder, [number13, number20]), ['login: #20, on origin/me/login, api #20 is ready to merge'])
  git(api, 'switch', '-q', 'main')
  commit(api, { 'main.js': 'x\n' })
  const session = openSession(folder, { 'example/api': [], 'example/web': [] })
  await session.look()
  assert.deepEqual(session.found.notOnABranch.map(({ branch, pushed, notPushed }) => [branch, pushed.name, notPushed]), [['main', 'main', 1]])
})

test('Orca makes a branch with another name to go on with a pull request', async () => {
  const { folder, api, theirs, number13 } = oneForAll()
  git(api, 'branch', '-q', 'topic', theirs)
  git(api, 'switch', '-qc', 'topic-2', '--no-track', theirs)
  git(api, 'config', 'branch.topic-2.base', theirs)
  follow(api, 'topic-2', 'origin', 'topic')
  commit(api, { 'mine.js': 'x\n' })
  const lines = async (...pulls) => (await see(folder, pulls)).filter((line) => line.startsWith('topic-2'))
  assert.deepEqual(await lines(number13), ['topic-2: #13, on origin/topic, Push api'])
  // It started from that one, and then it's something new. That's also so when somebody lets it follow the other one.
  for (const base of ['refs/remotes/origin/topic', 'origin/topic', 'refs/heads/topic']) {
    git(api, 'config', 'branch.topic-2.base', base)
    assert.deepEqual(await see(folder, [number13]), ['topic-2: none, not pushed, Open a pull request for api', "topic: #13, on origin/topic, Not everything here is in api #13"])
  }
})

test('a branch from a shared one does not go there, unless Orca made it for that', async () => {
  const { folder, api } = oneForAll()
  const develop = commit(api, { 'develop.js': 'x\n' })
  setRemote(api, 'origin', 'develop', develop)
  git(api, 'switch', '-qc', 'feature', 'origin/develop')
  const release = pull({ number: 4, title: 'Release 2', branch: 'develop', head: develop, baseHead: idOf(api, 'origin/main') })
  commit(api, { 'feature.js': 'x\n' })
  const own = ['develop: #4, not here, api #4 is ready to merge', 'feature: none, not pushed, Open a pull request for api']
  assert.deepEqual(await see(folder, [release]), own)
  // Orca writes down where it started, and lets it follow another one only to go on with a pull request.
  git(api, 'config', 'branch.feature.base', 'refs/remotes/origin/develop')
  assert.deepEqual(await see(folder, [release]), own)
  git(api, 'config', 'branch.feature.base', develop)
  assert.deepEqual(await see(folder, [release]), ['feature: #4, on origin/develop, Push api'])
  // The main branch of somebody's copy can have a pull request too, but nobody pushes to the main one of all.
  git(api, 'remote', 'add', 'me', 'https://github.com/me/api.git')
  setRemote(api, 'me', 'main', develop)
  const number5 = pull({ number: 5, branch: 'main', head: develop, baseHead: idOf(api, 'origin/main'), from: 'me/api' })
  follow(api, 'feature', 'me', 'main')
  assert.deepEqual(await see(folder, [number5]), ['feature: #5, on me/main, Push api'])
  follow(api, 'feature', 'origin', 'main')
  assert.deepEqual((await see(folder, [number5]))[0], 'feature: none, not pushed, Open a pull request for api')
})

test("the same name on the usual remote isn't enough for somebody else's work", async () => {
  const { folder, api, theirs, number13 } = oneForAll()
  git(api, 'switch', '-qc', 'topic')
  const mine = commit(api, { 'mine.js': 'x\n' })
  assert.deepEqual(await see(folder, [number13]), ['topic: none, on origin/topic, Open a pull request for api'])
  // A program opened this one for what somebody pushed from here, and then the commit was written again.
  setRemote(api, 'origin', 'topic', mine)
  git(api, 'commit', '-q', '--amend', '-m', 'Say it in another way')
  assert.deepEqual(await see(folder, [{ ...number13, head: mine }]), ['topic: #13, on origin/topic, Push api'])
  // More came from another computer, and nobody fetched it.
  assert.deepEqual(await see(folder, [{ ...number13, head: 'f'.repeat(40) }]), ['topic: #13, on origin/topic, Fetch api'])
  assert.deepEqual(await see(folder, [{ ...number13, head: theirs, isOwn: true }]), ['topic: #13, on origin/topic, Push api'])
})

test("what came from a shared branch is nothing that two branches have in common", async () => {
  const folder = manyRepos('api', 'web')
  const api = join(folder, 'api')
  git(api, 'switch', '-qc', 'develop')
  setRemote(api, 'origin', 'develop', commit(api, { 'develop.js': 'x\n' }))
  git(api, 'switch', '-q', 'main')
  const newest = commit(api, { 'main.js': 'x\n' })
  // Somebody else brings what's new on main into develop, from a branch with this name.
  for (const branch of ['main', 'topic']) setRemote(api, 'origin', branch, newest)
  const number13 = pull({ number: 13, branch: 'topic', into: 'develop', head: newest, baseHead: idOf(api, 'develop'), isOwn: false })
  git(api, 'switch', '-qc', 'topic')
  git(api, 'merge', '-q', '--no-edit', 'develop')
  commit(api, { 'mine.js': 'x\n' })
  assert.deepEqual(await see(folder, [number13]), ['topic: none, on origin/topic, Open a pull request for api'])
})

test("goes on with a pull request from a copy that isn't a remote here", async () => {
  const { folder, api, theirs, number13 } = oneForAll()
  const theirCopy = 'https://github.com/stranger/api.git'
  const number6 = { ...number13, number: 6, from: 'Stranger/api' }
  git(api, 'switch', '-qc', 'topic', '--no-track', theirs)
  assert.deepEqual(await see(folder, [number6]), ['topic: none, on origin/topic, Open a pull request for api'])
  // This is what GitHub's command line leaves behind.
  follow(api, 'topic', theirCopy)
  git(api, 'config', 'branch.topic.pushRemote', theirCopy)
  assert.deepEqual(await see(folder, [number6]), ['topic: #6, not pushed, api #6 is ready to merge'])
  commit(api, { 'mine.js': 'x\n' })
  assert.deepEqual(await see(folder, [number6]), ['topic: #6, not pushed, Push api'])
  git(api, 'branch', '-m', 'review')
  assert.deepEqual(await see(folder, [number6]), ['review: #6, not pushed, Push api'])
})

/**
 * Somebody works on a branch in their own copy, and an agent approved it. A colleague has a branch with the same name in
 * the original. Both have a pull request.
 */
function sameName() {
  const { folder, api, number13 } = oneForAll()
  const main = idOf(api, 'main')
  git(api, 'remote', 'add', 'mine', 'https://github.com/me/api.git')
  git(api, 'switch', '-qc', 'topic')
  const mine = commit(api, { 'mine.js': 'x\n' })
  setRemote(api, 'mine', 'topic', mine)
  saveRun({ workspace: folder, title: 'My task', status: 'approved', rounds: [{ number: 1, result: 'approved', commits: [{ repo: 'api', id: mine, branch: 'topic', base: main }] }] })
  const forget = () => {
    git(api, 'switch', '-q', 'main')
    git(api, 'branch', '-qD', 'topic')
  }
  return { folder, api, main, mine, forget, number13, number42: pull({ number: 42, title: 'Mine', branch: 'topic', head: mine, baseHead: main, from: 'me/api' }) }
}

/** Every change: its name, its pull requests, what comes next, and what the approval is worth. */
async function seeAll(folder, pulls) {
  const session = openSession(folder, { 'me/api': [], 'example/api': pulls, 'example/web': [] })
  await session.look()
  await session.askGitHub()
  return session.found.changes.map((change) => `${titleOf(change)}: ${change.parts.map(({ pull: its }) => (its ? `#${its.number}` : 'none'))}, ${nextOf(change).title}, ${approvalOf(change)?.text ?? 'no approval'}`).sort()
}

test('an approval stays with the pull request that has the commit, once the branch is gone', async () => {
  const { folder, api, forget, mine, number13, number42 } = sameName()
  const isExact = 'Exactly as it is now.'
  assert.deepEqual(await seeAll(folder, [number13, number42]), [`My task: #42, api #42 is ready to merge, ${isExact}`])
  forget()
  const inAnyOrder = async (...pulls) => {
    const [one, other] = [await seeAll(folder, pulls), await seeAll(folder, pulls.toReversed())]
    assert.deepEqual(one, other)
    return one
  }
  const ended = { state: 'merged', endedAt: Date.now(), mergedAs: null }
  // Their own copy can be a remote here or not, and it can be gone.
  for (const from of ['me/api', null]) {
    const its = { ...number42, from }
    assert.deepEqual(await inAnyOrder(number13, its), [`My task: #42, api #42 is ready to merge, ${isExact}`])
    assert.deepEqual(await inAnyOrder(number13, { ...its, ...ended }), [`My task: #42, Merged, ${isExact}`])
    if (from) git(api, 'remote', 'remove', 'mine')
  }
  // It doesn't matter who opened it.
  assert.deepEqual(await inAnyOrder(number13, { ...number42, isOwn: false, from: 'stranger/api' }), [`My task: #42, api #42 is ready to merge, ${isExact}`])
  // Somebody else can go on from the approved commit, and that's more than what was in the review.
  git(api, 'switch', '-q', '--detach', mine)
  const more = commit(api, { 'more.js': 'x\n' })
  assert.deepEqual((await inAnyOrder(number42, { ...number42, number: 60, title: 'More', head: more, from: 'stranger/api' })).at(-1), `My task: #42, api #42 is ready to merge, ${isExact}`)
  // Somebody wrote the work again and opened another one for it. Then it goes on in that one.
  git(api, 'switch', '-qc', 'again', mine)
  git(api, 'commit', '-q', '--amend', '-m', 'Say it better')
  const number50 = { ...number42, number: 50, title: 'Mine again', head: idOf(api, 'again') }
  git(api, 'switch', '-q', 'main')
  git(api, 'branch', '-qD', 'again')
  for (const state of ['closed', 'merged']) assert.deepEqual(await inAnyOrder(number13, { ...number42, ...ended, state }, number50), ['My task: #50, api #50 is ready to merge, Codex approved an older version of api.'])
  // From another place, it only has the same name.
  assert.deepEqual(await inAnyOrder({ ...number42, ...ended }, { ...number50, from: 'example/api' }), ['Mine again: #50, api #50 is ready to merge, no approval', `My task: #42, Merged, ${isExact}`])
})

test('a review stays with a branch that goes on after the merge, also when somebody got it from its pull request again', async () => {
  const { folder, api, main, mine, forget, number42 } = sameName()
  setRemote(api, 'origin', 'main', mine)
  const next = commit(api, { 'next.js': 'x\n' })
  setRemote(api, 'mine', 'topic', next)
  const ended = { state: 'merged', endedAt: Date.now(), mergedAs: null }
  const pulls = [{ ...number42, ...ended }, { ...number42, number: 51, title: 'Mine goes on', head: next, baseHead: mine, createdAt: Date.now() }]
  const changed = ['My task: #51, api #51 is ready to merge, Codex approved an older version of api.']
  assert.deepEqual(await seeAll(folder, pulls), changed)
  forget()
  assert.deepEqual(await seeAll(folder, pulls), changed)
  git(api, 'switch', '-qc', 'topic', '--track', 'mine/topic')
  assert.deepEqual(await seeAll(folder, pulls), changed)
  // With something new under the same name, nobody saw any of it.
  forget()
  git(api, 'switch', '-qc', 'topic', main)
  const other = commit(api, { 'other.js': 'x\n' })
  assert.deepEqual(await seeAll(folder, [pulls[0], { ...pulls[1], title: 'Something else', head: other, baseHead: main }]), ['My task: #42, Merged, Exactly as it is now.', 'Something else: #51, api #51 is ready to merge, no approval'])
})

test('a review stays with a branch that somebody wrote again since then, and does not go to one on top of that', async () => {
  const folder = manyRepos('api', 'web')
  const api = join(folder, 'api')
  const inRepo = (repo, branch) => {
    const at = join(folder, repo)
    if (git(at, 'branch', '--show-current') !== branch) git(at, 'switch', '-qc', branch)
    return { repo, branch, base: idOf(at, 'main'), id: commit(at, { [`${branch}.js`]: 'x\n' }) }
  }
  const [first, inWeb] = [inRepo('api', 'topic'), inRepo('web', 'page')]
  inRepo('api', 'more')
  git(api, 'switch', '-q', 'topic')
  git(api, 'commit', '-q', '--amend', '-m', 'Say it better')
  const review = (last) => saveRun({ id: 'rounds', workspace: folder, title: 'My task', status: 'approved', rounds: [[first, 'blocked'], [last, 'approved']].map(([one, result], index) => ({ number: index + 1, result, commits: [one] })) })
  const nextIn = (repo) => `none, Open a pull request for ${repo}`
  const more = `more: ${nextIn('api')}, no approval`
  // The newer version had its own round, or another repository did.
  review({ ...first, id: idOf(api, 'topic') })
  assert.deepEqual(await seeAll(folder, []), [`My task: ${nextIn('api')}, Exactly as it is now.`, more, `page: ${nextIn('web')}, no approval`])
  review(inWeb)
  assert.deepEqual(await seeAll(folder, []), [`My task: ${nextIn('web')}, Exactly as it is now.`, more, `topic: ${nextIn('api')}, Codex saw it in an earlier round, and then approved other work of the same task.`])
})

test('and when somebody uses the name of that branch again', async () => {
  const { folder, api, forget, number13, number42 } = sameName()
  forget()
  git(api, 'switch', '-qc', 'topic')
  commit(api, { 'other.js': 'x\n' })
  const other = 'topic: none, Open a pull request for api, no approval'
  assert.deepEqual(await seeAll(folder, [number13, number42]), ['My task: #42, api #42 is ready to merge, Exactly as it is now.', other])
  assert.deepEqual(await seeAll(folder, [number13, { ...number42, state: 'merged', endedAt: Date.now() }]), ['My task: #42, Merged, Exactly as it is now.', other])
})

test('what somebody wrote again after the approval is still the same work, also when the approved commit is somewhere else', async () => {
  const { folder, api, mine, number13, number42 } = sameName()
  git(api, 'branch', 'before', mine)
  git(api, 'commit', '-q', '--amend', '-m', 'Say it better')
  const approvedIs = (where) => `The version of api that Codex approved is ${where}, and not what's here now.`
  assert.deepEqual(await seeAll(folder, [number13]), [`My task: none, Open a pull request for api, ${approvedIs('on mine/topic')}`, 'before: none, Open a pull request for api, no approval'])
  git(api, 'branch', '-qD', 'before')
  assert.deepEqual(await seeAll(folder, [number13, number42]), [`My task: #42, Push api, ${approvedIs('in the pull request')}`])
})

test("somebody's own pull requests are in sight, wherever they come from", async () => {
  const { folder, api, main } = sameName()
  const elsewhere = { branch: 'idea', baseHead: main, updatedAt: 2000 }
  const pulls = [
    pull({ ...elsewhere, number: 5, title: 'From a copy', from: 'me/api', head: '5'.repeat(40) }),
    pull({ ...elsewhere, number: 6, title: 'From a copy that is gone', from: null, head: '6'.repeat(40), updatedAt: 1000 }),
    pull({ ...elsewhere, number: 7, title: 'From somebody else', from: 'stranger/api', head: '7'.repeat(40), isOwn: false })
  ]
  git(api, 'remote', 'remove', 'mine')
  const others = async () => (await seeAll(folder, pulls)).filter((line) => !line.startsWith('My task'))
  assert.deepEqual(await others(), ['From a copy that is gone: #6, Fetch api, no approval', 'From a copy: #5, Fetch api, no approval'])
  // Git doesn't push the branch there, and says where it does.
  git(api, 'switch', '-qc', 'idea', 'main')
  pulls[0].head = pulls[1].head = commit(api, { 'idea.js': 'x\n' })
  commit(api, { 'more.js': 'x\n' })
  const textsWith = async (its) => {
    const session = openSession(folder, { 'example/api': [its], 'example/web': [] })
    await session.look()
    await session.askGitHub()
    return nextOf(session.found.changes.find(({ parts }) => parts[0].branch === 'idea')).text
  }
  assert.equal(await textsWith(pulls[0]), "1 commit isn't in the pull request yet. Git pushes api to origin/idea, but api #5 comes from idea in me/api.")
  assert.equal(await textsWith(pulls[1]), "1 commit isn't in the pull request yet. Git pushes api to origin/idea, but api #6 comes from a copy that's gone.")
})

test('a remote can have another address to push to', async () => {
  const { folder, api, theirs, number13 } = oneForAll()
  git(api, 'config', 'remote.origin.pushurl', 'git@github.com:me/api.git')
  git(api, 'switch', '-qc', 'topic', '--track', 'origin/topic')
  commit(api, { 'mine.js': 'x\n' })
  const number5 = { ...number13, number: 5, from: 'me/api', isOwn: true }
  assert.deepEqual(await see(folder, [number13]), ['topic: none, on origin/topic, Open a pull request for api'])
  assert.deepEqual(await see(folder, [number13, number5]), ['topic: #5, on origin/topic, Push api'])
})

test('what somebody made on a branch is still its work when nothing on it is new here anymore', async () => {
  const folder = manyRepos('api', 'web')
  const api = join(folder, 'api')
  git(api, 'switch', '-qc', 'login')
  const first = commit(api, { 'login.js': 'x\n' })
  // Somebody else went on with it, and a program opened the pull request.
  const theirs = git(api, 'commit-tree', `${first}^{tree}`, '-p', first, '-m', 'More')
  setRemote(api, 'origin', 'login', theirs)
  const number13 = pull({ number: 13, branch: 'login', head: theirs, baseHead: idOf(api, 'main'), isOwn: false })
  const its = ['login: #13, on origin/login, Pull api']
  assert.deepEqual(await see(folder, [number13]), its)
  // They started again here. At first, nothing is on it, and then it's something else.
  git(api, 'reset', '-q', '--hard', 'main')
  assert.deepEqual(await see(folder, [number13]), its)
  commit(api, { 'again.js': 'x\n' })
  assert.deepEqual(await see(folder, [number13]), ['login: #13, on origin/login, Push api'])
  // Or all of it is in another branch here too. And new work goes to another remote, which doesn't have this one.
  git(api, 'reset', '-q', '--hard', first)
  git(api, 'commit', '-q', '--amend', '-m', 'Add a login')
  git(api, 'branch', 'develop')
  git(api, 'remote', 'add', 'me', 'https://github.com/me/api.git')
  git(api, 'config', 'remote.pushDefault', 'me')
  assert.deepEqual(await see(folder, [number13]), ['login: #13, on origin/login, Push api'])
  // When nobody made it here, somebody else's only has the same name.
  git(api, 'switch', '-q', 'main')
  git(api, 'branch', '-qD', 'login')
  git(api, 'switch', '-qc', 'login', 'develop')
  assert.deepEqual(await see(folder, [number13]), [])
})

test('a branch can go to a remote that nothing says a word about', async () => {
  const { folder, api, number13 } = oneForAll()
  git(api, 'remote', 'add', 'me', 'https://github.com/me/api.git')
  git(api, 'switch', '-qc', 'work')
  setRemote(api, 'me', 'work', commit(api, { 'mine.js': 'x\n' }))
  const number5 = pull({ number: 5, branch: 'work', head: idOf(api, 'work'), baseHead: idOf(api, 'main'), from: 'me/api' })
  assert.deepEqual(await see(folder, [number5]), ['work: #5, on me/work, api #5 is ready to merge'])
  commit(api, { 'more.js': 'x\n' })
  assert.deepEqual(await see(folder, [number5]), ['work: #5, on me/work, Push api'])
  assert.deepEqual(await see(folder, [{ ...number13, branch: 'work' }]), ['work: none, on me/work, Open a pull request for api'])
})
