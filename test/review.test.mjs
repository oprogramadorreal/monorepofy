import assert from 'node:assert/strict'
import { renameSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { outlineOf, patchFor } from '../src/review.mjs'
import { looseChange } from '../src/view.mjs'
import { setViewed, stateOf } from '../src/viewed.mjs'
import { APP, commit, git, manyRepos, markOf, newTask, openSession, pull, push, saveRun, write } from './helpers.mjs'

/** A task with work in two repositories, and one session that looked at it. */
async function newReview(work, pulls = {}) {
  const folder = manyRepos('api', 'web')
  const root = newTask(folder, 'login', ['api', 'web'])
  const [api, web] = ['api', 'web'].map((name) => join(root, name))
  const heads = work({ api, web })
  const session = openSession(root, typeof pulls === 'function' ? pulls({ heads, base: git(api, 'rev-parse', 'main') }) : pulls)
  await session.look()
  await session.askGitHub()
  const [change] = session.found.changes
  const outline = (view, more) => outlineOf(change, { view, session, ...more })
  const patch = (view, repo, group, path, more = {}) => patchFor(change, { view, part: change.parts.find((part) => part.repo === repo).id, group, path, ...more }, session)
  return { api, web, session, change, outline, patch }
}
const listOf = ({ view, parts }) => ({ view, ...Object.fromEntries(parts.map(({ repo, groups }) => [repo, groups.map(({ id, title, files }) => [title || id, files.map(({ path, status }) => `${path} ${status}`)])])) })
const added = ({ text }) => text.split('\n').filter((line) => /^\+(?!\+\+)/.test(line)).map((line) => line.slice(1))

test('shows a change in every repository, as a whole and by how far it got', async () => {
  const { outline, patch } = await newReview(({ api, web }) => {
    commit(api, { 'app.js': APP.replace('one', 'committed'), 'src/login.js': 'x\n' }, 'Add the login')
    write(api, 'app.js', APP.replace('one', 'staged'))
    git(api, 'add', 'app.js')
    write(api, 'app.js', APP.replace('one', 'on disk'))
    write(api, 'src/new.js', 'y\n')
    write(web, 'package-lock.json', '{}\n')
  })
  const all = await outline('all')
  assert.deepEqual(all.views.map(({ id }) => id), ['all', 'committed', 'loose'])
  assert.deepEqual(listOf(all), { view: 'all', api: [['all', ['app.js changed', 'src/login.js added', 'src/new.js new']]], web: [['all', ['package-lock.json new']]] })
  assert.deepEqual(all.parts[0].commits.map(({ title }) => title), ['Add the login'])
  assert.deepEqual(all.parts.flatMap(({ groups }) => groups[0].files).map(({ isLoose, isFolded }) => [isLoose, isFolded]), [[true, false], [false, false], [true, false], [true, true]])
  // A repository without anything in a view isn't in it.
  assert.deepEqual(listOf(await outline('committed')), { view: 'committed', api: [['committed', ['app.js changed', 'src/login.js added']]] })
  assert.deepEqual(listOf(await outline('loose')), { view: 'loose', api: [['Partly staged', ['app.js changed']], ['Not staged', ['src/new.js new']]], web: [['unstaged', ['package-lock.json new']]] })
  assert.deepEqual(added(await patch('all', 'api', 'all', 'app.js')), ['on disk'])
  assert.deepEqual(added(await patch('committed', 'api', 'committed', 'app.js')), ['committed'])
  const { text } = await patch('loose', 'api', 'partly', 'app.js')
  assert.match(text, /^-committed$/m, 'only what came after the last commit')
  assert.deepEqual(added({ text }), ['on disk'])
  assert.deepEqual(added(await patch('loose', 'api', 'partly', 'app.js', { half: 'staged' })), ['staged'])
  assert.deepEqual(added(await patch('loose', 'api', 'partly', 'app.js', { half: 'unstaged' })), ['on disk'])
  assert.equal((await patch('all', 'api', 'all', 'app.js', { isWhole: true })).text.split('\n').filter((line) => /^ /.test(line)).length, 9)
})

test('what somebody staged and then took back is still there to see', async () => {
  const { api, outline, patch } = await newReview(({ api: folder }) => {
    write(folder, 'app.js', APP.replace('one', 'staged'))
    git(folder, 'add', 'app.js')
    write(folder, 'app.js', APP)
  })
  const { parts: [{ groups: [{ id, files: [file] }] }] } = await outline('loose')
  assert.deepEqual([id, file.path, file.note, file.added, file.removed], ['partly', 'app.js', 'undone', 0, 0])
  assert.deepEqual([added(await patch('loose', 'api', 'partly', 'app.js')), added(await patch('loose', 'api', 'partly', 'app.js', { half: 'staged' })), added(await patch('loose', 'api', 'partly', 'app.js', { half: 'unstaged' }))], [[], ['staged'], ['one']])
  // The page has to notice when only that is different, and nothing on the disk is.
  assert.equal(file.staged, git(api, 'rev-parse', ':app.js'))
})

test('has a way to look at only the commits as soon as anything else is somewhere', async () => {
  const { outline } = await newReview(({ api, web }) => {
    commit(api, { 'login.js': 'x\n' })
    write(web, 'form.js', 'x\n')
  })
  assert.deepEqual((await outline('all')).views.map(({ id }) => id), ['all', 'committed', 'loose'])
  assert.deepEqual(listOf(await outline('committed')), { view: 'committed', api: [['committed', ['login.js added']]] })
  assert.deepEqual(listOf(await outline('loose')), { view: 'loose', web: [['unstaged', ['form.js new']]] })
})

test('only gives what is in the list', async () => {
  const { patch } = await newReview(({ api }) => void write(api, 'login.js', 'x\n'))
  for (const path of ['README.md', '../web/app.js', 'app.js', join(process.env.HOME, 'secret')]) await assert.rejects(patch('all', 'api', 'all', path), /isn't part of the change/)
  await assert.rejects(patch('all', 'api', 'pull', 'login.js'), /isn't part of the change/)
})

test('shows a file with conflicts against the branch, and not both sides at once', async () => {
  const { outline, patch, change } = await newReview(({ api }) => {
    const main = commit(join(api), { 'app.js': APP.replace('one', 'mine') })
    git(api, 'switch', '-qc', 'theirs', `${main}~1`)
    commit(api, { 'app.js': APP.replace('one', 'theirs'), 'other.js': 'x\n' })
    git(api, 'switch', '-q', 'login')
    assert.throws(() => git(api, 'merge', 'theirs'))
  })
  assert.equal(change.parts[0].busy, 'merge')
  assert.deepEqual(listOf(await outline('loose')), { view: 'loose', api: [['With conflicts', ['app.js changed']], ['Staged', ['other.js added']]] })
  const { files: [file] } = (await outline('loose')).parts[0].groups[0]
  assert.equal(file.note, 'conflict')
  const { text } = await patch('loose', 'api', 'conflicts', 'app.js')
  assert.match(text, /^@@ -1,4 \+1,8 @@$/m)
  assert.deepEqual(added({ text }), ['<<<<<<< HEAD', '=======', 'theirs', '>>>>>>> theirs'])
})

test('a file with conflicts stays one of its own, also when a new one has its text', async () => {
  const { outline, patch } = await newReview(({ api }) => {
    git(api, 'rm', '-q', 'app.js')
    commit(api, {}, 'Take it out')
    git(api, 'switch', '-qc', 'other', 'main')
    commit(api, { 'app.js': `${APP}eleven\n` }, 'Add a line')
    assert.throws(() => git(api, 'merge', '-q', 'login'))
    write(api, 'copy.js', `${APP}eleven\n`)
    git(api, 'add', 'copy.js')
    rmSync(join(api, 'app.js'))
  })
  const loose = await outline('loose')
  assert.deepEqual(listOf(loose), { view: 'loose', api: [['With conflicts', ['app.js deleted']], ['Staged', ['copy.js added']]] })
  assert.deepEqual(loose.parts[0].groups.flatMap(({ files }) => files.map(({ note }) => note)), ['conflict', ''])
  assert.equal((await patch('loose', 'api', 'conflicts', 'app.js')).text.split('\n').filter((line) => /^-(?!--)/.test(line)).length, 11)
})

test('the old name of a file is staged as soon as the new one is', async () => {
  const { api, session, outline, patch } = await newReview(({ api: folder }) => {
    git(folder, 'mv', 'app.js', 'changed.js')
    write(folder, 'changed.js', 'quite\nanother\ntext\n')
  })
  assert.deepEqual(listOf(await outline('loose')), { view: 'loose', api: [['Staged', ['app.js deleted']], ['Partly staged', ['changed.js added']]] })
  assert.deepEqual(added(await patch('loose', 'api', 'partly', 'changed.js')), ['quite', 'another', 'text'])
  // The old name is a file of its own here, so all of this one is new. It isn't empty.
  const [staged, unstaged] = await Promise.all(['staged', 'unstaged'].map((half) => patch('loose', 'api', 'partly', 'changed.js', { half })))
  assert.deepEqual([staged.status, added(staged)], ['added', APP.trim().split('\n')])
  assert.deepEqual([unstaged.status, added(unstaged)], ['changed', ['quite', 'another', 'text']])
  // Somebody makes another one with the old name. Only that isn't staged.
  write(api, 'app.js', `${APP}eleven\n`)
  await session.look()
  assert.deepEqual(listOf(await outlineOf(session.found.changes[0], { view: 'loose', session })), { view: 'loose', api: [['Partly staged', ['app.js changed', 'changed.js added']]] })
})

test('two files that are staged apart stay two, also when one gets the text of the other', async () => {
  const { outline, patch } = await newReview(({ api }) => {
    git(api, 'rm', '-q', 'app.js')
    write(api, 'other.js', 'quite\nanother\ntext\n')
    git(api, 'add', 'other.js')
    write(api, 'other.js', APP)
  })
  assert.deepEqual(listOf(await outline('loose')), { view: 'loose', api: [['Staged', ['app.js deleted']], ['Partly staged', ['other.js added']]] })
  assert.deepEqual(added(await patch('loose', 'api', 'partly', 'other.js', { half: 'staged' })), ['quite', 'another', 'text'])
  assert.deepEqual(added(await patch('loose', 'api', 'partly', 'other.js', { half: 'unstaged' })), APP.trim().split('\n'))
})

test('a new name that is staged stays one, whatever comes after it', async () => {
  const { outline, patch } = await newReview(({ api }) => {
    git(api, 'mv', 'app.js', 'login.js')
    write(api, 'login.js', APP.replace('one', 'later'))
  })
  const loose = await outline('loose')
  assert.deepEqual(loose.parts[0].groups.map(({ id, files }) => [id, files.map(({ from, path, status }) => [from, path, status])]), [['partly', [['app.js', 'login.js', 'renamed']]]])
  const [staged, unstaged] = await Promise.all(['staged', 'unstaged'].map((half) => patch('loose', 'api', 'partly', 'login.js', { half })))
  assert.deepEqual([staged.status, added(staged), unstaged.status, added(unstaged)], ['renamed', [], 'changed', ['later']])
})

test('a staged file that gets another name on the disk is still there to compare', async () => {
  const { outline, patch } = await newReview(({ api }) => {
    write(api, 'app.js', 'quite\nanother\ntext\n')
    write(api, 'new.js', 'something\nthat is new\n')
    git(api, 'add', '-A')
    for (const [from, to] of [['app.js', 'moved.js'], ['new.js', 'newer.js']]) {
      renameSync(join(api, from), join(api, to))
      git(api, 'add', '-N', to)
    }
  })
  const loose = await outline('loose')
  assert.deepEqual(listOf(loose), { view: 'loose', api: [['Partly staged', ['app.js deleted', 'new.js changed']], ['Not staged', ['moved.js added', 'newer.js added']]] })
  const removed = ({ text }) => text.split('\n').filter((line) => /^-(?!--)/.test(line)).map((line) => line.slice(1))
  for (const [path, lines] of [['app.js', ['quite', 'another', 'text']], ['new.js', ['something', 'that is new']]]) {
    const [staged, unstaged] = await Promise.all(['staged', 'unstaged'].map((half) => patch('loose', 'api', 'partly', path, { half })))
    assert.deepEqual([added(staged), unstaged.status, added(unstaged), removed(unstaged)], [lines, 'deleted', [], lines])
  }
})

test('who read all of the work did not read a commit that somebody took back since', async () => {
  const { session, outline } = await newReview(({ api: folder }) => {
    commit(folder, { 'app.js': APP.replace('one', 'committed') }, 'Change it')
    write(folder, 'app.js', APP)
    git(folder, 'add', 'app.js')
  })
  const [part] = session.found.changes[0].parts
  const seen = async (view) => (await outline(view, { seen: stateOf })).parts[0].groups[0].files.map(({ note, seen: state }) => [note, state])
  assert.deepEqual(await seen('all'), [['undone', 'new']])
  await setViewed(part, part.files, true)
  assert.deepEqual([await seen('all'), await seen('committed'), await seen('loose')], [[['undone', 'viewed']], [['', 'new']], [['', 'new']]])
})

test('shows what a pull request has, when this computer has it too', async () => {
  const { outline, patch } = await newReview(({ api, web }) => {
    const pushed = commit(api, { 'app.js': APP.replace('one', 'pushed') })
    push(api, 'login')
    commit(api, { 'app.js': APP.replace('one', 'later') })
    commit(web, { 'form.js': 'x\n' })
    return { pushed }
  }, ({ heads: { pushed }, base }) => ({
    // Main has more on GitHub by now, and nobody fetched that.
    'example/api': [pull({ branch: 'login', head: pushed, baseHead: 'f'.repeat(40) })],
    // Somebody else pushed this from another computer.
    'example/web': [pull({ number: 2, branch: 'login', head: 'c'.repeat(40), baseHead: base, from: 'example/web' })]
  }))
  const { view, parts: [api, web] } = await outline('pull')
  assert.deepEqual([view, api.groups[0].files.map(({ path }) => path), web.groups], ['pull', ['app.js'], []])
  assert.match(web.problem, /doesn't have the commits of #2 yet/)
  assert.deepEqual(added(await patch('pull', 'api', 'pull', 'app.js')), ['pushed'])
})

test("says where to look when a pull request isn't on this computer at all", async () => {
  const folder = manyRepos('api', 'web')
  const session = openSession(folder, { 'example/api': [pull({ number: 9, branch: 'elsewhere', head: 'f'.repeat(40) })], 'example/web': [] })
  await session.look()
  await session.askGitHub()
  const { parts: [part] } = await outlineOf(session.found.changes[0], { view: 'all', session })
  assert.deepEqual([part.groups, part.notes[0].text], [[], '1 file on GitHub, +1 −0'])
  assert.match(part.problem, /doesn't have the commits of #9 yet/)
})

test('a view that is gone becomes the one with everything', async () => {
  const { outline } = await newReview(({ api }) => void commit(api, { 'login.js': 'x\n' }))
  const { view, views } = await outline('loose')
  assert.deepEqual([view, views.length], ['all', 1])
})

test('files of the same folder stay together', async () => {
  const { outline } = await newReview(({ api }) => {
    for (const path of ['src/z.js', 'src/a/deep.js', 'src/a.js', 'z.js']) write(api, path, 'x\n')
  })
  assert.deepEqual((await outline('all')).parts[0].groups[0].files.map(({ path }) => path), ['z.js', 'src/a.js', 'src/z.js', 'src/a/deep.js'])
})

test('leaves out what was there before the task, and shows that by itself', async () => {
  const { api, session, outline } = await newReview(({ api: folder }) => {
    write(folder, 'notes.txt', 'mine\n')
    saveRun({ workspace: dirname(folder), start: { repos: { api: { head: git(folder, 'rev-parse', 'HEAD'), branch: 'login', changes: { 'notes.txt': markOf('mine\n') } } } } })
    write(folder, 'login.js', 'x\n')
  })
  assert.deepEqual(listOf(await outline('all')), { view: 'all', api: [['all', ['login.js new']]] })
  assert.deepEqual(listOf(await outline('loose')), { view: 'loose', api: [['unstaged', ['login.js new']]] })
  const theirs = looseChange(session.found.notOnABranch[0], session.project)
  assert.deepEqual(listOf(await outlineOf(theirs, { view: 'loose', session })), { view: 'loose', api: [['unstaged', ['notes.txt new']]] })
  assert.deepEqual(added(await patchFor(theirs, { view: 'all', part: theirs.parts[0].id, group: 'all', path: 'notes.txt' }, session)), ['mine'])
  // Once somebody changes it, nobody knows anymore whose it is, so it's part of the work again.
  write(api, 'notes.txt', 'ours\n')
  assert.deepEqual((await session.look()).changes[0].parts[0].files.map(({ path }) => path), ['login.js', 'notes.txt'])
})

test('what a commit does with a file from before the task is still part of the work', async () => {
  const { api, session, change, outline, patch } = await newReview((folders) => {
    const repos = {}
    for (const [name, folder] of Object.entries(folders)) {
      const head = commit(folder, { 'app.js': APP.replace('one', 'committed') })
      const mine = APP.replace('one', 'mine')
      // In the second one, somebody gave it another name too.
      if (name === 'web') git(folder, 'mv', 'app.js', 'main.js')
      write(folder, name === 'web' ? 'main.js' : 'app.js', mine)
      if (name === 'web') git(folder, 'add', 'main.js')
      repos[name] = { head, branch: 'login', changes: name === 'web' ? { 'main.js': markOf(mine, 'R.') } : { 'app.js': markOf(mine, '.M') } }
      write(folder, 'login.js', 'x\n')
      git(folder, 'add', 'login.js')
      git(folder, 'commit', '-qm', 'Add the login', '--', 'login.js')
    }
    saveRun({ workspace: dirname(folders.api), start: { repos } })
  })
  const seenIn = async (parts, view) => Object.fromEntries((await outlineOf(parts, { view, session })).parts.map(({ repo, groups }) => [repo, groups.flatMap(({ files }) => files.map(({ path, status, isLoose }) => `${path} ${status}${isLoose ? ', loose' : ''}`))]))
  const work = ['app.js changed', 'login.js added']
  assert.deepEqual([change.parts.map(({ uncommitted }) => uncommitted), (await outline('loose')).view, await seenIn(change, 'all')], [[0, 0], 'all', { api: work, web: work }])
  for (const repo of ['api', 'web']) assert.deepEqual(added(await patch('all', repo, 'all', 'app.js')), ['committed'])
  const theirs = session.found.notOnABranch.map((part) => looseChange(part, session.project))
  for (const view of ['all', 'loose']) assert.deepEqual(await Promise.all(theirs.map((item) => seenIn(item, view))), [{ api: ['app.js changed, loose'] }, { web: ['main.js renamed, loose'] }])
  for (const [index, path] of ['app.js', 'main.js'].entries()) {
    const { text } = await patchFor(theirs[index], { view: 'all', part: theirs[index].parts[0].id, group: 'all', path }, session)
    // What's committed already isn't new here.
    assert.match(text, /^-committed$/m)
    assert.deepEqual(added({ text }), ['mine'])
  }
  // Having read one of them says nothing about the other.
  const [part] = change.parts
  await setViewed(part, part.files, true)
  assert.deepEqual([stateOf(part, part.files[0]), stateOf(theirs[0].parts[0], theirs[0].parts[0].files[0])], ['viewed', 'new'])
})

test('a file that was taken out of Git and is still there is one file', async () => {
  const { api, outline, patch } = await newReview(({ api: folder, web }) => {
    git(folder, 'rm', '-q', '--cached', 'app.js', 'docs/guide.md')
    write(folder, 'app.js', APP.replace('one', 'ONE'))
    // Here a commit already took it out.
    git(web, 'rm', '-q', 'app.js')
    commit(web)
    write(web, 'app.js', APP.replace('two', 'TWO'))
  })
  const { parts: [{ groups: [{ files }] }, web] } = await outline('all')
  assert.deepEqual(files.map(({ path, status, added: more, removed, note }) => [path, status, more, removed, note]), [['app.js', 'changed', 1, 1, ''], ['docs/guide.md', 'changed', 0, 0, 'undone']])
  assert.deepEqual(web.groups[0].files.map(({ path, status, added: more, removed }) => [path, status, more, removed]), [['app.js', 'changed', 1, 1]])
  assert.deepEqual([added(await patch('all', 'api', 'all', 'app.js')), added(await patch('all', 'web', 'all', 'app.js'))], [['ONE'], ['TWO']])
  assert.deepEqual(listOf(await outline('loose')), { view: 'loose', api: [['Partly staged', ['app.js changed', 'docs/guide.md changed']]], web: [['unstaged', ['app.js new']]] })
  assert.equal(git(api, 'status', '--porcelain').split('\n').length, 4)
})
