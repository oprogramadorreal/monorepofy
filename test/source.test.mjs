// Which pull request belongs to a branch: only one that comes from where that branch goes.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'
import { nextOf } from '../src/view.mjs'
import { commit, git, manyRepos, newTask, openSession, pull } from './helpers.mjs'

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

/** For every branch with work on it: its pull request, where it's pushed, and what comes next. */
async function see(folder, pulls) {
  const session = openSession(folder, { 'me/api': [], 'example/api': pulls, 'example/web': [] })
  await session.look()
  await session.askGitHub()
  return session.found.changes.map((change) => {
    const [{ branch, pull: its, pushed, isAway }] = change.parts
    const where = isAway ? 'not here' : pushed ? `on ${pushed.remote}/${pushed.name}` : 'not pushed'
    return `${branch}: ${its ? `#${its.number}` : 'none'}, ${where}, ${nextOf(change).title}`
  }).sort()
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
  assert.deepEqual(await see(folder, [number13]), ['part-2: none, not pushed, Open a pull request for api', other])
  const pushed = idOf(api, 'part-2')
  setRemote(api, 'origin', 'part-2', pushed)
  assert.deepEqual(await see(folder, [number13]), ['part-2: none, on origin/part-2, Open a pull request for api', other])
  // It was merged into the other one, and then its branch was deleted on GitHub.
  git(api, 'update-ref', '-d', 'refs/remotes/origin/part-2')
  setRemote(api, 'origin', 'topic', pushed)
  const number14 = pull({ number: 14, branch: 'part-2', into: 'topic', head: pushed, baseHead: theirs, state: 'merged', endedAt: 5 })
  assert.deepEqual(await see(folder, [{ ...number13, head: pushed }, number14]), ['part-2: #14, on origin/topic, api #14 is only in topic', other])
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
  assert.deepEqual(await see(folder, [number13]), ['mine: none, not pushed, Open a pull request for api', 'topic: #13, not here, api #13 is ready to merge'])
  setRemote(api, 'origin', 'topic', head)
  assert.deepEqual(await see(folder, [{ ...number13, head }]), ['mine: #13, on origin/topic, api #13 is ready to merge'])
  git(api, 'commit', '-q', '--amend', '-m', 'Say it in another way')
  assert.deepEqual(await see(folder, [{ ...number13, head }]), ['mine: #13, on origin/topic, Push api'])
  // Git takes the settings along.
  git(api, 'branch', '-m', 'mine', 'renamed')
  assert.deepEqual(await see(folder, [{ ...number13, head }]), ['renamed: #13, on origin/topic, Push api'])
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
    assert.deepEqual(await lines(number13), ['topic-2: none, not pushed, Open a pull request for api'])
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
