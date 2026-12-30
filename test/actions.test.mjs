import assert from 'node:assert/strict'
import { chmodSync, cpSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { fetchOne, pullOne, startJob, switchOne } from '../src/actions.mjs'
import { identityOf } from '../src/disk.mjs'
import { standingNow } from '../src/standing.mjs'
import { commit, git, isThere, newFolder, newRemote, newRepo, read, write } from './helpers.mjs'

/** A repository with a remote that's really there, with main following the one on it. */
function newShared() {
  const folder = newRepo(join(newFolder(), 'api'))
  const others = newRemote(folder)
  git(folder, 'branch', '-q', '-u', 'origin/main')
  const repo = { name: 'api', folder, checkout: folder, remote: null, base: null, task: null }
  const seen = () => standingNow(repo)
  return {
    folder, repo, seen, ...others,
    fetch: async () => fetchOne(await seen()),
    pull: async (how) => {
      const { brought, ...result } = await pullOne(repo, await seen(), how)
      return result
    },
    goTo: async (to, how) => switchOne(repo, await seen(), { to, ...how }),
    head: () => git(folder, 'rev-parse', 'HEAD'),
    branch: () => git(folder, 'branch', '--show-current')
  }
}
const set = (folder, settings) => { for (const [name, value] of settings) git(folder, 'config', '--add', name, value) }

test('gets what is new and deletes nothing, whatever the settings say', async () => {
  const { folder, fetch, seen, pushTheirs, theirs } = newShared()
  pushTheirs('old', { 'old.js': 'x\n' })
  pushTheirs('release/1', { 'release.js': 'x\n' })
  await fetch()
  git(folder, 'tag', 'mine')
  git(folder, 'branch', 'release/1')
  git(theirs, 'push', '-q', 'origin', '--delete', 'old', 'release/1')
  const head = pushTheirs('main', { 'new.js': 'x\n' })
  // The last one would put what's on the remote in place of the branches here.
  set(folder, [['fetch.prune', 'true'], ['fetch.pruneTags', 'true'], ['remote.origin.prune', 'true'], ['remote.origin.pruneTags', 'true'], ['remote.origin.fetch', '+refs/heads/release/*:refs/heads/release/*']])
  assert.deepEqual(await fetch(), { state: 'done', text: '' })
  assert.deepEqual(git(folder, 'for-each-ref', '--format=%(refname:short)').split('\n'), ['main', 'release/1', 'origin', 'origin/main', 'origin/old', 'origin/release/1', 'mine'])
  assert.equal(git(folder, 'rev-parse', 'origin/main'), head)
  const { ahead, behind, fetchedAt } = await seen()
  assert.deepEqual([ahead, behind, Date.now() - fetchedAt < 60_000], [0, 1, true])

  git(folder, 'config', '--unset-all', 'remote.origin.fetch')
  set(folder, [['remote.origin.fetch', '+refs/*:refs/*']])
  assert.match((await fetch()).text, /^Git has no safe place for what's on origin\./)
})

test('moves a branch forward to what is on the remote, and only when it has nothing of its own', async () => {
  const { folder, pull, pushTheirs, head } = newShared()
  assert.deepEqual(await pull(), { state: 'same', text: 'Nothing new.' })
  const second = pushTheirs('main', { 'new.js': 'x\n' })
  assert.deepEqual([await pull(), head()], [{ state: 'done', text: '1 new commit' }, second])
  // Files that nobody committed stay, and with all repositories at once, so does everything around them.
  const third = pushTheirs('main', { 'more.js': 'x\n' })
  write(folder, 'app.js', 'mine\n')
  write(folder, 'notes.md', 'mine\n')
  assert.deepEqual([await pull(), head()], [{ state: 'stays', text: '2 files not committed. To pull it anyway, press it in the list.' }, second])
  assert.deepEqual([await pull({ isOne: true }), head(), read(folder, 'app.js'), read(folder, 'notes.md')], [{ state: 'done', text: '1 new commit' }, third, 'mine\n', 'mine\n'])
  // Unless they're in the way.
  pushTheirs('main', { 'app.js': 'theirs\n' })
  assert.deepEqual([await pull({ isOne: true }), head(), read(folder, 'app.js')], [{ state: 'failed', text: 'app.js would be overwritten. Move it away or commit it first.' }, third, 'mine\n'])
  const own = commit(folder, {}, 'Mine')
  assert.deepEqual([await pull(), head()], [{ state: 'stays', text: '1 commit here and 1 on origin/main. Merge or rebase it yourself, or ask an agent.' }, own])
  git(folder, 'merge', '-q', 'origin/main', '-X', 'ours')
  assert.deepEqual(await pull(), { state: 'same', text: 'Nothing new.' })
})

test('knows exactly which commits a pull brought, whatever happens after that', async () => {
  const { folder, repo, seen, pushTheirs, goTo, head } = newShared()
  const pull = async () => pullOne(repo, await seen())
  const from = head()
  const theirs = [pushTheirs('main', { 'new.js': 'x\n' }), pushTheirs('main', { 'new.js': 'y\n' })]
  const { brought } = await pull()
  assert.deepEqual(brought, { folder, identity: identityOf(folder), branch: 'main', from, to: theirs[1], commits: 2 })
  assert.equal((await pull()).brought, undefined)
  commit(folder, { 'app.js': 'mine\n' }, 'Mine')
  git(folder, 'branch', 'login')
  assert.equal((await goTo('login')).brought, undefined)
  assert.deepEqual(git(folder, 'log', '--reverse', '--format=%H', `${brought.from}..${brought.to}`).split('\n'), theirs)
})

test('knows them also when something else goes wrong then', async () => {
  const { folder, repo, seen, pushTheirs, head } = newShared()
  const hook = (line) => chmodSync(write(folder, '.git/hooks/post-merge', `#!/bin/sh\n${line}\n`), 0o755)
  for (const [line, wanted] of [['git switch -q -c other', 'done'], ['echo changed > app.js', 'unsure']]) {
    const [from, to] = [head(), pushTheirs('main', { 'new.js': `${line}\n` })]
    hook(line)
    const { state, brought } = await pullOne(repo, await seen())
    assert.deepEqual([state, brought], [wanted, { folder, identity: identityOf(folder), branch: 'main', from, to, commits: 1 }])
    git(folder, 'switch', '-q', 'main')
  }
})

test('only new files are no reason to skip one, because Git never overwrites them', async () => {
  const { folder, pull, pushTheirs, head } = newShared()
  write(folder, 'notes.md', 'mine\n')
  const second = pushTheirs('main', { 'new.js': 'x\n' })
  assert.deepEqual([await pull(), head()], [{ state: 'done', text: '1 new commit' }, second])
  pushTheirs('main', { 'notes.md': 'theirs\n' })
  assert.deepEqual([await pull(), head(), read(folder, 'notes.md')], [{ state: 'failed', text: 'notes.md would be overwritten. Move it away or commit it first.' }, second, 'mine\n'])
})

test('never replaces a file that Git ignores, neither with a pull nor on another branch', async () => {
  const { folder, pull, goTo, fetch, pushTheirs, head, branch } = newShared()
  pushTheirs('main', { '.gitignore': '.env\n' })
  await pull()
  const before = head()
  write(folder, '.env', 'SECRET=mine\n')
  git(folder, 'config', 'core.excludesFile', '')
  const theirs = { '.env': 'SECRET=theirs\n', '.gitignore': '' }
  pushTheirs('main', theirs)
  pushTheirs('login', { 'login.js': 'x\n' })
  await fetch()
  const refusal = { state: 'failed', text: '.env would be overwritten. Move it away or commit it first.' }
  assert.deepEqual([await pull(), await goTo('login'), head(), branch(), read(folder, '.env')], [refusal, refusal, before, 'main', 'SECRET=mine\n'])
})

test('nothing in the settings makes something else out of a pull', async () => {
  for (const settings of [
    [['merge.autoStash', 'true'], ['rebase.autoStash', 'true'], ['branch.main.mergeOptions', '--squash']],
    [['merge.ff', 'false'], ['pull.rebase', 'true'], ['branch.main.mergeOptions', '--no-ff -s ours']],
    [['branch.main.mergeOptions', '--no-commit --autostash']]
  ]) {
    const { folder, pull, pushTheirs, head } = newShared()
    set(folder, settings)
    const second = pushTheirs('main', { 'app.js': 'theirs\n' })
    assert.deepEqual([await pull(), head(), git(folder, 'status', '--porcelain')], [{ state: 'done', text: '1 new commit' }, second, ''])
    pushTheirs('main', { 'app.js': 'theirs again\n' })
    write(folder, 'app.js', 'mine\n')
    assert.deepEqual([(await pull({ isOne: true })).state, head(), read(folder, 'app.js'), git(folder, 'stash', 'list')], ['failed', second, 'mine\n', ''])
  }
  // In a setting on the command line, this name would end too early.
  const { folder, pull, goTo, fetch, pushTheirs, head } = newShared()
  pushTheirs('a=b', { 'a.js': 'x\n' })
  await fetch()
  await goTo('a=b')
  set(folder, [['branch.a=b.mergeOptions', '--squash']])
  const second = pushTheirs('a=b', { 'b.js': 'x\n' })
  assert.deepEqual([await pull(), head()], [{ state: 'done', text: '1 new commit' }, second])
})

test('only pulls from the branch that belongs to this one', async () => {
  const { folder, pull, goTo, seen, pushTheirs, head, remote } = newShared()
  // Somebody started a branch from main, and Git wrote that down as if it belonged to it.
  git(folder, 'switch', '-qc', 'login', '--track', 'origin/main')
  pushTheirs('main', { 'new.js': 'x\n' })
  const before = head()
  assert.deepEqual([await pull(), head()], [{ state: 'alone', text: "login isn't on a remote yet." }, before])
  // Only the remote can say that somebody else pushed one with this name.
  pushTheirs('login', { 'theirs.js': 'x\n' })
  const unknown = { state: 'stays', text: "Git doesn't know that login belongs to origin/login. To tell it, run git branch -u origin/login in it." }
  assert.deepEqual([await pull(), head()], [unknown, before])
  git(folder, 'branch', '--unset-upstream')
  assert.deepEqual([await pull(), head()], [unknown, before])
  // The name here can be another one, like for somebody else's pull request.
  git(folder, 'branch', '-q', '-u', 'origin/login')
  git(folder, 'branch', '-m', 'their-login')
  set(folder, [['branch.their-login.base', 'refs/remotes/origin/main']])
  const { ahead, behind } = await seen()
  assert.deepEqual([ahead, behind], [0, 2])
  assert.deepEqual([await pull(), head()], [{ state: 'done', text: '2 new commits' }, git(folder, 'rev-parse', 'origin/login')])
  // Somebody deleted it, and what this computer remembers about it doesn't count anymore.
  git(folder, 'reset', '-q', '--hard', 'HEAD~1')
  git(remote, 'branch', '-qD', 'login')
  const last = head()
  assert.deepEqual([await pull(), head()], [{ state: 'stays', text: "origin/login isn't there anymore." }, last])
  assert.equal((await goTo('main')).state, 'done')
  // In a clone of a single branch, the settings only name that one.
  git(folder, 'config', 'remote.origin.fetch', '+refs/heads/main:refs/remotes/origin/main')
  git(folder, 'switch', '-qc', 'search')
  git(folder, 'push', '-q', '-u', 'origin', 'search')
  const next = pushTheirs('search', { 'search.js': 'x\n' })
  assert.deepEqual([(await pull()).state, head(), git(folder, 'rev-parse', 'origin/search')], ['done', next, next])
})

test('one shared branch never goes to what is in another one', async () => {
  const { folder, fetch, pull, pushTheirs, head } = newShared()
  pushTheirs('release', { 'release.js': 'x\n' })
  pushTheirs('develop', { 'develop.js': 'x\n' })
  await fetch()
  git(folder, 'switch', '-qc', 'release', '--track', 'origin/develop')
  const before = head()
  pushTheirs('develop', { 'more.js': 'x\n' })
  const unknown = { state: 'stays', text: "Git doesn't know that release belongs to origin/release. To tell it, run git branch -u origin/release in it." }
  assert.deepEqual([await pull(), head()], [unknown, before])
  // Orca writes down where it started.
  set(folder, [['branch.release.base', 'refs/remotes/origin/develop']])
  assert.deepEqual([await pull(), head()], [unknown, before])
  // Without one of its own, that can also be the same branch with another name.
  git(folder, 'branch', '-m', 'dev')
  assert.deepEqual([await pull(), head()], [{ state: 'stays', text: "dev follows origin/develop, and nobody knows whether that's the same branch. Pull it in a terminal." }, before])
})

test('goes on when only a fetch can say that a branch belongs to one with another name', async () => {
  const { folder, fetch, pull, pushTheirs, head } = newShared()
  pushTheirs('login', { 'login.js': 'x\n' })
  await fetch()
  git(folder, 'switch', '-qc', 'mine', '--track', 'origin/login')
  const next = pushTheirs('login', { 'form.js': 'x\n' })
  git(folder, 'update-ref', '-d', 'refs/remotes/origin/login')
  assert.deepEqual([await pull(), head()], [{ state: 'done', text: '1 new commit' }, next])
  git(folder, 'update-ref', '-d', 'refs/remotes/origin/login')
  assert.deepEqual([await pull(), head()], [{ state: 'same', text: 'Nothing new.' }, next])
})

test('where Git pushes a branch says nothing about where it pulls from', async () => {
  const { folder, fetch, pull, pushTheirs, head } = newShared()
  pushTheirs('login', { 'login.js': 'x\n' })
  pushTheirs('published', { 'published.js': 'x\n' })
  await fetch()
  git(folder, 'switch', '-qc', 'mine', '--track', 'origin/login')
  git(folder, 'config', 'remote.origin.push', 'refs/heads/mine:refs/heads/published')
  const next = pushTheirs('login', { 'form.js': 'x\n' })
  assert.deepEqual([await pull(), head()], [{ state: 'done', text: '1 new commit' }, next])
  // Without a word about that, it stays.
  git(folder, 'branch', '--unset-upstream')
  assert.deepEqual([await pull(), head()], [{ state: 'stays', text: "Git doesn't know that mine belongs to origin/published. To tell it, run git branch -u origin/published in it." }, next])
})

test('only goes to what this fetch got', async () => {
  const { folder, pull, pushTheirs, head } = newShared()
  const before = head()
  pushTheirs('main', { 'new.js': 'x\n' })
  // Nothing says that, so it's as good as somebody else's fetch at the same moment.
  set(folder, [['remote.origin.fetch', '^refs/heads/main']])
  assert.deepEqual([await pull(), head()], [{ state: 'stays', text: "Nobody here knows what's in origin/main." }, before])
})

test('says when a repository inside of another one stays behind, and goes on without it', async () => {
  const { folder, theirs, pull, goTo, seen, head } = newShared()
  const inner = newRepo(join(newFolder(), 'lib'))
  const allow = ['-c', 'protocol.file.allow=always']
  const save = (message) => {
    git(theirs, 'commit', '-qam', message)
    git(theirs, 'push', '-q')
  }
  git(theirs, ...allow, 'submodule', '--quiet', 'add', inner, 'lib')
  save('Use lib')
  assert.deepEqual((await pull()).state, 'done')
  git(folder, ...allow, 'submodule', '--quiet', 'update', '--init')
  assert.equal((await seen()).inner, 0)
  commit(inner, { 'app.js': 'newer\n' })
  git(join(theirs, 'lib'), 'pull', '-q')
  save('Use the newest lib')
  assert.deepEqual(await pull(), { state: 'done', text: '1 new commit', trouble: 'lib is a repository inside of it, and still at another commit. Before you run git submodule update, save the files in there that Git ignores, because it can replace them.' })
  // That's no work of anybody, so it's no reason to stay behind.
  write(theirs, 'app.js', 'theirs\n')
  save('Something else')
  assert.deepEqual([await pull(), head()], [{ state: 'done', text: '1 new commit' }, git(theirs, 'rev-parse', 'HEAD')])
  git(folder, 'branch', 'login')
  assert.deepEqual(await goTo('login'), { state: 'stays', text: '1 repository inside of it is at another commit.' })
  git(folder, ...allow, 'submodule', '--quiet', 'update')
  assert.equal((await goTo('login')).state, 'done')
})

test('leaves a repository inside of another one alone, whatever the settings say', async () => {
  const { folder, theirs, pull, goTo } = newShared()
  const inner = newRepo(join(newFolder(), 'lib'))
  const allow = ['-c', 'protocol.file.allow=always']
  // An older version of it has a file that a newer one ignores.
  const older = commit(inner, { '.env': 'SECRET=theirs\n' })
  git(inner, 'rm', '-q', '--cached', '.env')
  commit(inner, { '.gitignore': '.env\n' })
  git(theirs, ...allow, 'submodule', '--quiet', 'add', inner, 'lib')
  git(theirs, 'commit', '-qam', 'Use lib')
  git(theirs, 'push', '-q')
  await pull()
  git(folder, ...allow, 'submodule', '--quiet', 'update', '--init')
  const lib = join(folder, 'lib')
  git(lib, 'switch', '-qc', 'mine')
  write(lib, '.env', 'SECRET=mine\n')
  git(folder, 'config', 'submodule.recurse', 'true')
  const state = () => [git(lib, 'branch', '--show-current'), read(lib, '.env')]
  const before = state()
  git(join(theirs, 'lib'), 'switch', '-q', '--detach', older)
  git(theirs, 'switch', '-qc', 'older')
  git(theirs, 'commit', '-qam', 'Use an older lib')
  git(theirs, 'push', '-q', '-u', 'origin', 'older')
  git(folder, 'fetch', '-q')
  const trouble = 'lib is a repository inside of it, and still at another commit. Before you run git submodule update, save the files in there that Git ignores, because it can replace them.'
  assert.deepEqual([await goTo('older', { remote: 'origin' }), state()], [{ state: 'done', text: 'main → older', trouble }, before])
  git(folder, '-c', 'submodule.recurse=false', 'switch', '-q', 'main')
  git(theirs, 'push', '-q', 'origin', 'older:main')
  assert.deepEqual([await pull(), state()], [{ state: 'done', text: '1 new commit', trouble }, before])
})

test('goes to a branch that is here, or makes one that follows the remote', async () => {
  const { folder, goTo, fetch, seen, pushTheirs, branch, head } = newShared()
  const theirs = pushTheirs('login', { 'login.js': 'x\n' })
  await fetch()
  assert.deepEqual([await goTo('login', { remote: 'origin' }), branch(), head()], [{ state: 'done', text: 'main → login' }, 'login', theirs])
  assert.deepEqual((await seen()).follows, { remote: 'origin', name: 'login' })
  assert.deepEqual([await goTo('login'), await goTo('main'), branch()], [{ state: 'same', text: 'On login already.' }, { state: 'done', text: 'login → main' }, 'main'])
  assert.deepEqual([await goTo('nowhere'), await goTo(null), branch()], [{ state: 'stays', text: "There's no nowhere in it." }, { state: 'stays', text: "Nobody knows which branch is its default. You can choose one in Orca's project settings." }, 'main'])
  // Somebody else decides what a branch on a remote is called.
  git(folder, 'update-ref', 'refs/remotes/origin/-f', 'HEAD')
  git(folder, 'update-ref', 'refs/heads/--detach', 'HEAD')
  assert.deepEqual([(await goTo('-f')).state, (await goTo('--detach')).state, branch()], ['stays', 'stays', 'main'])
  const other = join(newFolder(), 'api')
  git(folder, 'worktree', 'add', '-qb', 'search', other)
  assert.deepEqual([await goTo('search'), branch()], [{ state: 'stays', text: `search is checked out in another folder, ${other}.` }, 'main'])
})

test('leaves a repository alone while there is something that could get lost or mixed up', async () => {
  const { folder, goTo, branch, head } = newShared()
  git(folder, 'branch', 'login')
  write(folder, 'notes.md', 'mine\n')
  assert.deepEqual([await goTo('login'), branch()], [{ state: 'stays', text: '1 new file not committed.' }, 'main'])
  // A person can say that it's fine to take new files along.
  assert.deepEqual([(await goTo('login', { isSure: true })).state, branch(), read(folder, 'notes.md')], ['done', 'login', 'mine\n'])
  // Git calls a file new that somebody took out for the next commit, and that's a change of its own.
  git(folder, 'rm', '-q', '--cached', 'app.js')
  assert.deepEqual([await goTo('main', { isSure: true }), branch(), git(folder, 'status', '--porcelain')], [{ state: 'stays', text: '2 files not committed.' }, 'login', 'D  app.js\n?? app.js\n?? notes.md'])
  git(folder, 'reset', '-q')
  write(folder, 'app.js', 'mine\n')
  assert.deepEqual([await goTo('main', { isSure: true }), branch()], [{ state: 'stays', text: '2 files not committed.' }, 'login'])
  const first = commit(folder, {}, 'Mine')

  git(folder, 'switch', '-q', '--detach')
  assert.equal((await goTo('main')).state, 'done', 'login still has this commit')
  git(folder, 'switch', '-q', '--detach', 'login')
  const lone = commit(folder, { 'lone.js': 'x\n' })
  assert.deepEqual([await goTo('main'), head()], [{ state: 'stays', text: "It's at a commit that isn't on any branch. Nobody would find that again." }, lone])

  git(folder, 'switch', '-q', 'main')
  commit(folder, { 'app.js': 'on main\n' })
  assert.throws(() => git(folder, 'merge', '-q', first))
  assert.deepEqual([await goTo('login'), branch()], [{ state: 'stays', text: "It's in the middle of a merge. Finish that first, or stop it." }, 'main'])
  git(folder, 'merge', '--abort')
  git(folder, 'bisect', 'start')
  assert.match((await goTo('login')).text, /^It's in the middle of a bisect\./)
})

test('only does what the person saw', async () => {
  const { folder, repo, seen, pushTheirs, branch, head } = newShared()
  git(folder, 'branch', 'login')
  pushTheirs('main', { 'new.js': 'x\n' })
  const before = await seen()
  const mine = commit(folder, { 'mine.js': 'x\n' })
  const changed = { state: 'stays', text: 'It changed after the panel showed it. Look at it, and press once more.' }
  assert.deepEqual([await pullOne(repo, before), await switchOne(repo, before, { to: 'login' }), head(), branch()], [changed, changed, mine, 'main'])
  // Another repository in the same place is something else too.
  const { mark } = await seen()
  rmSync(folder, { recursive: true, force: true, maxRetries: 5 })
  newRepo(folder)
  assert.deepEqual([await switchOne(repo, { ...before, mark }, { to: 'login' }), branch()], [changed, 'main'])
})

test('looks again at everything when it had to wait for another Git', async () => {
  const { folder, goTo, pull, pushTheirs, head, branch } = newShared()
  git(folder, 'branch', 'login')
  const [before, next] = [head(), pushTheirs('main', { 'new.js': 'x\n' })]
  const lock = join(folder, '.git', 'index.lock')
  /** Starts something while another Git is busy, which does this before it's done. */
  const during = async (work, meanwhile) => {
    writeFileSync(lock, '')
    const answer = work()
    await sleep(1200)
    meanwhile()
    rmSync(lock)
    return answer
  }
  const changed = { state: 'stays', text: 'It changed after the panel showed it. Look at it, and press once more.' }
  assert.deepEqual([await during(pull, () => git(folder, 'symbolic-ref', 'HEAD', 'refs/heads/login')), branch(), head(), git(folder, 'rev-parse', 'main')], [changed, 'login', before, before])
  assert.deepEqual([await during(() => goTo('main'), () => {}), await during(pull, () => {}), head()], [{ state: 'done', text: 'login → main' }, { state: 'done', text: '1 new commit' }, next])
  // One that crashed never comes back.
  writeFileSync(lock, '')
  assert.deepEqual([await goTo('login'), branch()], [{ state: 'failed', text: 'Another Git is busy in it. Try again in a moment. When no other Git is running, delete index.lock in its .git folder.' }, 'main'])
})

test('says which branch moved when somebody went to another one in the same moment', async () => {
  const { folder, repo, seen, pull, pushTheirs, head, branch } = newShared()
  git(folder, 'branch', 'login')
  const [before, next] = [head(), pushTheirs('main', { 'new.js': 'x\n' })]
  /** Git runs these in the middle of its work. */
  const hook = (name, line) => chmodSync(write(folder, `.git/hooks/${name}`, `#!/bin/sh\n${line}\n`), 0o755)
  // At this moment it read the files already, and didn't write down yet where the branch is.
  hook('post-index-change', 'git symbolic-ref HEAD refs/heads/login')
  const { state, text, brought } = await pullOne(repo, await seen())
  assert.deepEqual([state, branch(), git(folder, 'rev-parse', 'login', 'main')], ['unsure', 'login', `${next}\n${before}`])
  assert.deepEqual([brought.branch, brought.from, brought.to], ['login', before, next])
  assert.equal(text, `Somebody went to login at the same moment, so that moved, and main didn't. To see where it was before, run git reflog in it.`)
  rmSync(join(folder, '.git/hooks/post-index-change'))
  git(folder, 'reset', '-q', '--keep', before.slice(0, 10))
  assert.deepEqual([git(folder, 'rev-parse', 'login'), git(folder, 'status', '--porcelain')], [before, ''])
  // This one comes after that, so nothing has to be taken back.
  git(folder, 'switch', '-q', 'main')
  git(folder, 'branch', 'other', next)
  hook('post-merge', 'git switch -q other')
  assert.deepEqual([await pull(), branch(), git(folder, 'rev-parse', 'main')], [{ state: 'done', text: '1 new commit', trouble: "Somebody went to other at the same moment, and that's what's checked out now." }, 'other', next])
})

test('asks right before it moves something, and goes nowhere else than somebody chose', async () => {
  const { folder, repo, seen, goTo, fetch, pull, pushTheirs, head, branch } = newShared()
  const before = head()
  pushTheirs('login', { 'login.js': 'x\n' })
  pushTheirs('main', { 'new.js': 'x\n' })
  await fetch()
  const objection = async () => 'An agent started to work here.'
  const stays = (text) => ({ state: 'stays', text })
  assert.deepEqual([await goTo('login', { remote: 'origin', objection }), await pull({ objection }), branch(), head()], [stays('An agent started to work here.'), stays('An agent started to work here.'), 'main', before])
  // Somebody made one with this name here, and it's about something else. Or it was here, and somebody deleted it.
  const saw = await seen()
  git(folder, 'branch', 'login')
  assert.deepEqual([(await switchOne(repo, saw, { to: 'login', remote: 'origin' })).state, branch()], ['stays', 'main'])
  git(folder, 'branch', '-D', 'login')
  assert.deepEqual([(await switchOne(repo, saw, { to: 'login', remote: null })).state, branch()], ['stays', 'main'])
  // While Orca answers, somebody can go on. These commits and files aren't on the branch where it would go.
  git(folder, 'switch', '-q', '--detach')
  const meanwhile = (work) => async () => void work()
  assert.deepEqual([(await goTo('main', { objection: meanwhile(() => commit(folder, { 'lone.js': 'x\n' })) })).state, branch()], ['stays', ''])
  git(folder, 'switch', '-q', 'main')
  assert.deepEqual([await goTo('login', { objection: meanwhile(() => write(folder, 'app.js', 'mine\n')) }), branch()], [stays('1 file not committed.'), 'main'])
  git(folder, 'restore', 'app.js')

  // Git reads settings in more places than the plugin does.
  const other = newFolder('elsewhere')
  cpSync(folder, other, { recursive: true, filter: (path) => !path.endsWith('.git') })
  git(folder, 'config', 'core.worktree', other)
  const elsewhere = stays("Git's settings say that its files are in another folder. Do it in a terminal.")
  assert.deepEqual([await goTo('login'), await pull(), git(folder, 'rev-parse', 'HEAD', 'main')], [elsewhere, elsewhere, `${before}\n${before}`])
  git(folder, 'config', '--unset', 'core.worktree')
  git(folder, 'config', 'extensions.worktreeConfig', 'true')
  for (const [name, value] of [['branch.main.merge', 'refs/heads/login'], ['branch.main.remote', 'upstream']]) {
    git(folder, 'config', '--worktree', name, value)
    assert.deepEqual([await pull(), head()], [stays("Git's settings say something else about what main follows. Pull it in a terminal."), before])
    git(folder, 'config', '--worktree', '--unset', name)
  }
  assert.equal((await pull()).state, 'done')
})

test('says when something goes wrong after Git moved it, or in the middle', async () => {
  const { folder, goTo, branch } = newShared()
  git(folder, 'branch', 'login')
  const hook = write(folder, '.git/hooks/post-checkout', '#!/bin/sh\necho "fatal: no more space" >&2\nexit 3\n')
  chmodSync(hook, 0o755)
  assert.deepEqual([await goTo('login'), branch()], [{ state: 'done', text: 'main → login', trouble: 'Git said: no more space' }, 'login'])
  write(folder, '.git/hooks/post-checkout', '#!/bin/sh\necho changed > app.js\n')
  const { state, text } = await goTo('main')
  assert.deepEqual([state, branch()], ['unsure', 'main'])
  assert.match(text, /^login → main, but some files aren't as Git has them\./)
})

test('says in plain words why it cannot get anything, and never asks for a password', async (t) => {
  const { folder, fetch, pull, pushTheirs, head } = newShared()
  pushTheirs('main', { 'new.js': 'x\n' })
  git(folder, 'fetch', '-q')
  const before = head()
  const from = async (url) => {
    git(folder, 'remote', 'set-url', 'origin', url)
    return [await fetch(), await pull()].map(({ state, text }) => `${state}: ${text}`)
  }
  assert.deepEqual(await from(join(newFolder(), 'gone.git')), Array(2).fill("failed: origin isn't there, or you have no access to it."))
  assert.deepEqual(await from('http://127.0.0.1:1/x.git'), Array(2).fill("failed: Can't reach origin. Are you online?"))
  const server = createServer((_, response) => response.writeHead(401, { 'WWW-Authenticate': 'Basic realm="x"' }).end()).listen(0, '127.0.0.1')
  t.after(() => server.close())
  await new Promise((resolve) => server.once('listening', resolve))
  assert.deepEqual(await from(`http://127.0.0.1:${server.address().port}/x.git`), Array(2).fill('failed: Git needs a sign-in for origin. Run git fetch in it once, in a terminal.'))
  // What this computer knew from before is no reason to move.
  assert.equal(head(), before)
})

test('does many at once but one after the other in the same repository, and stops when somebody says so', async () => {
  const running = new Set()
  let most = 0
  const seen = []
  const item = (repo, gitFolder = repo) => ({ repo, gitFolder, work: async () => {
    assert.ok(!running.has(gitFolder), 'never two in the same repository')
    running.add(gitFolder)
    most = Math.max(most, running.size)
    await sleep(20)
    running.delete(gitFolder)
    if (repo === 'broken') throw new Error('No idea')
    return { state: 'done', text: repo }
  } })
  const last = async () => void seen.push('last')
  const job = startJob('fetch', [item('a', '/x'), item('b', '/x'), item('broken'), ...Array.from({ length: 12 }, (_, index) => item(`r${index}`))], ({ doing, results, isRunning }) => seen.push([doing.length, results.length, isRunning]), last)
  await job.ended
  assert.deepEqual([job.isRunning, job.results.length, most], [false, 15, 6])
  assert.deepEqual(job.results.find(({ repo }) => repo === 'broken'), { repo: 'broken', label: 'broken', folder: null, branch: null, state: 'unsure', text: 'No idea' })
  assert.deepEqual([seen.length, seen.slice(-3)], [33, [[0, 15, true], 'last', [0, 15, false]]])

  const stopped = startJob('fetch', Array.from({ length: 20 }, (_, index) => item(`s${index}`)), () => {})
  await sleep(5)
  stopped.stop()
  await stopped.ended
  assert.deepEqual(Object.entries(Object.groupBy(stopped.results, ({ state }) => state)).map(([state, some]) => [state, some.length]).sort(), [['done', 6], ['stopped', 14]])
  assert.ok(!isThere('/x'))
})
