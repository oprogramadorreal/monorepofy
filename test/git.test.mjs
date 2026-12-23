import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { apart, hasCommits, hasMoreThan, isPartOf, looseFiles, lookAt, mergeBases, patchOf } from '../src/git.mjs'
import { run } from '../src/run.mjs'
import { APP, commit, git, home, newFeature, newFolder, newRemote, newRepo, read, seen, write } from './helpers.mjs'

test('puts together what is committed, staged, changed and new', async () => {
  const { folder, base } = newFeature()
  commit(folder, { 'app.js': APP.replace('two', 'TWO') }, 'Shout two\n\nCo-Authored-By: Claude <noreply@anthropic.com>')
  write(folder, 'staged.js', 'a\nb\n')
  git(folder, 'add', 'staged.js')
  write(folder, 'app.js', APP.replace('two', 'TWO').replace('nine', 'NINE'))
  write(folder, 'new dir/new.js', 'x\ny\nz')
  rmSync(join(folder, 'docs/guide.md'))
  const { work, files, look } = await seen(folder, base)
  assert.deepEqual(work.files.map(({ path, status, added, removed }) => [path, status, added, removed]), [
    ['app.js', 'M', 2, 2],
    ['docs/guide.md', 'D', 0, 1],
    ['new dir/new.js', 'A', 3, 0],
    ['staged.js', 'A', 2, 0]
  ])
  assert.deepEqual([work.inCommits.map(({ path }) => path), files['app.js'].isLoose, files['new dir/new.js'].isUntracked], [['app.js'], true, true])
  assert.deepEqual(work.commits.map(({ title, agents }) => [title, agents]), [['Shout two', ['Claude']]])
  const { staged, unstaged } = await looseFiles(look)
  assert.deepEqual(staged.map(({ path }) => path), ['staged.js'])
  assert.deepEqual(unstaged.map(({ path }) => path), ['app.js', 'docs/guide.md', 'new dir/new.js'])
})

test('a file that went back to how it was stays in sight while the index still changes it', async () => {
  const { folder, base } = newFeature()
  write(folder, 'app.js', 'staged\n')
  git(folder, 'add', 'app.js')
  write(folder, 'app.js', APP)
  const { look, files } = await seen(folder, base)
  assert.equal(git(folder, 'diff', base, '--', 'app.js'), '')
  assert.equal(files['app.js'].isUndone, true)
  const { staged, unstaged } = await looseFiles(look)
  assert.deepEqual([staged.length, unstaged.length], [1, 1])
})

test('a file that went back to how it was stays in sight while a commit still changes it', async () => {
  const { folder, base } = newFeature()
  commit(folder, { 'app.js': 'committed\n' })
  write(folder, 'app.js', APP)
  const { files, work } = await seen(folder, base)
  assert.deepEqual([files['app.js'].isUndone, files['app.js'].isLoose, work.inCommits.length], [true, true, 1])
})

test('knows every commit, even when there are too many to list', async () => {
  const { folder, base } = newFeature()
  // The quick way to make many of them.
  const each = Array.from({ length: 130 }, (_, index) => `commit refs/heads/feature\ncommitter Test <test@example.com> ${1.7e9 + index} +0000\ndata 5\nAgain\n${index ? '' : `from ${base}\n`}`)
  execFileSync('git', ['fast-import', '--quiet'], { cwd: folder, input: each.join('\n') })
  const { work } = await seen(folder, base)
  const all = git(folder, 'rev-list', 'HEAD', `^${base}`).split('\n')
  assert.deepEqual([work.commits.map(({ id }) => id), work.otherCommits], [all.slice(0, 100), all.slice(100)])
  assert.equal(work.otherCommits.length, 30)
})

test("doesn't ask Git again how far a branch is from the one that it follows", async (t) => {
  const { folder, base } = newFeature()
  const { pushTheirs } = newRemote(folder)
  pushTheirs('feature', { 'one.js': '1\n' })
  const tip = pushTheirs('feature', { 'two.js': '2\n' })
  git(folder, 'fetch', '-q')
  git(folder, 'branch', '-qu', 'origin/feature')
  // Every Git that starts writes in here what it's asked.
  const log = join(newFolder(), 'asked.txt')
  const settings = write(home, '.gitconfig', `[trace2]\n\tnormalTarget = ${JSON.stringify(log.replaceAll('\\', '/'))}\n`)
  t.after(() => rmSync(settings))
  const askedFor = async () => {
    rmSync(log, { force: true })
    const { head } = await lookAt(folder)
    const found = { ...(await apart(folder, head, tip)), isTheSame: (await apart(folder, tip, head)).onlyA, bases: await mergeBases(folder, tip, head) }
    return [found, readFileSync(log, 'utf8').match(/(?<= start .* )(status|rev-list|merge-base)(?= )/g)]
  }
  assert.deepEqual(await askedFor(), [{ onlyA: 0, onlyB: 2, isTheSame: 2, bases: [base] }, ['status']])
  commit(folder, { 'mine.js': 'x\n' })
  assert.deepEqual(await askedFor(), [{ onlyA: 1, onlyB: 2, isTheSame: 2, bases: [base] }, ['status', 'merge-base']])
  git(folder, 'merge', '-q', '--no-edit', 'origin/feature')
  assert.deepEqual(await askedFor(), [{ onlyA: 2, onlyB: 0, isTheSame: 0, bases: [tip] }, ['status']])
})

test('counts again when somebody moves a branch while Git looks', async (t) => {
  const { folder, base } = newFeature()
  git(folder, 'config', 'branch.feature.remote', 'origin')
  git(folder, 'config', 'branch.feature.merge', 'refs/heads/feature')
  const each = Array.from({ length: 40 }, (_, index) => `commit refs/remotes/origin/feature\ncommitter Test <test@example.com> ${1.7e9 + index} +0000\ndata 5\nAgain\n${index ? '' : `from ${base}\n`}`)
  execFileSync('git', ['fast-import', '--quiet'], { cwd: folder, input: each.join('\n') })
  const ids = git(folder, 'rev-list', '--reverse', `${base}..origin/feature`).split('\n')
  git(folder, 'pack-refs', '--all')
  const packed = read(folder, '.git/packed-refs')
  // Git keeps a branch in a file of its own, or in one with all of them.
  const places = [['.git/packed-refs', (id) => packed.replace(ids.at(-1), id)], ['.git/refs/remotes/origin/feature', (id) => `${id}\n`]]
  let at = 0
  const moving = setInterval(() => {
    const [file, text] = places[at < ids.length / 2 ? 0 : 1]
    try {
      renameSync(write(folder, '.git/next', text(ids[at])), join(folder, file))
      at++
    } catch {
      // On Windows, that doesn't work while Git reads the old one.
    }
    if (at === ids.length) clearInterval(moving)
  }, 1)
  t.after(() => clearInterval(moving))
  while (at < ids.length) await lookAt(folder)
  const ways = await Promise.all(ids.map((id) => apart(folder, base, id)))
  assert.deepEqual(ways, ids.map((_, index) => ({ onlyA: 0, onlyB: index + 1 })))
})

test('knows which commits are here, and asks again about the others after another look', async () => {
  const { folder, base } = newFeature()
  const elsewhere = newFeature().folder
  const later = commit(elsewhere, { 'later.js': 'x\n' })
  // GitHub said these, so they can be anything.
  const ids = [base, git(folder, 'rev-parse', 'HEAD^{tree}'), later, null, '--help', `${base}\n${base}`]
  const areHere = async () => ids.map(await hasCommits(folder, ids))
  assert.deepEqual(await areHere(), [true, false, false, false, false, false])
  git(folder, 'fetch', '-q', elsewhere, 'feature')
  await lookAt(folder)
  assert.deepEqual(await areHere(), [true, false, true, false, false, false])
})

test('committing a file as it is changes nothing about it', async () => {
  const { folder, base } = newFeature()
  write(folder, 'app.js', 'mine\n')
  write(folder, 'new.js', 'new\n')
  const before = await seen(folder, base)
  commit(folder)
  const after = await seen(folder, base)
  for (const path of ['app.js', 'new.js']) assert.equal(before.files[path].after, after.files[path].after)
  write(folder, 'app.js', 'mine again\n')
  assert.notEqual((await seen(folder, base)).files['app.js'].after, after.files['app.js'].after)
})

/** The size and time of everything in a folder. */
const everythingIn = (folder) => readdirSync(folder, { recursive: true }).map((name) => {
  const { size, mtimeMs } = statSync(join(folder, name))
  return `${name} ${size} ${mtimeMs}`
})

test('a rename goes with the rest of it, whatever is committed already', async () => {
  const listed = async (folder, base) => (await seen(folder, base)).work.files.map(({ path, from, status, isLoose }) => [path, from, status, isLoose])
  // A commit gave it another name, and then somebody deleted it.
  const one = newFeature()
  git(one.folder, 'mv', 'app.js', 'main.js')
  commit(one.folder)
  assert.deepEqual(await listed(one.folder, one.base), [['main.js', 'app.js', 'R', false]])
  rmSync(join(one.folder, 'main.js'))
  assert.deepEqual(await listed(one.folder, one.base), [['app.js', null, 'D', false], ['main.js', null, 'A', true]])
  // A commit has a copy, and the first one is gone since then.
  const two = newFeature()
  commit(two.folder, { 'copy.js': APP })
  rmSync(join(two.folder, 'app.js'))
  assert.deepEqual(await listed(two.folder, two.base), [['copy.js', 'app.js', 'R', true]])
})

test("a file that's still there wasn't renamed", async () => {
  const { folder, base } = newFeature()
  const changed = async () => (await seen(folder, base)).work.files.filter(({ isUndone }) => !isUndone).map(({ path, from, status, added, removed }) => [path, from, status, added, removed])
  git(folder, 'mv', 'app.js', 'other.js')
  assert.deepEqual(await changed(), [['other.js', 'app.js', 'R', 0, 0]])
  // Somebody put the old one back, and Git only knows about the new one.
  write(folder, 'app.js', APP)
  assert.deepEqual(await changed(), [['other.js', null, 'A', 10, 0]])
  write(folder, 'app.js', `${APP}eleven\n`)
  assert.deepEqual(await changed(), [['app.js', null, 'M', 1, 0], ['other.js', null, 'A', 10, 0]])
  commit(folder)
  assert.deepEqual(await changed(), [['app.js', null, 'M', 1, 0], ['other.js', null, 'A', 10, 0]])
})

test('a file with conflicts stays one of its own, also when another one has its text', async () => {
  const { folder } = newFeature()
  git(folder, 'rm', '-q', 'app.js')
  commit(folder)
  git(folder, 'switch', '-qc', 'other', 'main')
  commit(folder, { 'app.js': `${APP}eleven\n` })
  assert.throws(() => git(folder, 'merge', '-q', 'feature'))
  git(folder, 'mv', 'docs/guide.md', 'docs/b.md')
  write(folder, 'copy.js', `${APP}eleven\n`)
  git(folder, 'add', 'copy.js')
  rmSync(join(folder, 'app.js'))
  const { conflicts } = await looseFiles(await lookAt(folder))
  assert.deepEqual(conflicts.map(({ path, from, status, added, removed }) => [path, from, status, added, removed]), [['app.js', null, 'D', 0, 11]])
})

test("a file that's gone stays in sight next to one with conflicts", async () => {
  const { folder, base } = newFeature()
  // Git takes the one that's gone for the old name of the one with conflicts, because their texts are alike.
  git(folder, 'mv', 'app.js', 'a.js')
  commit(folder, { 'b.js': APP })
  git(folder, 'switch', '-qc', 'other', 'main')
  commit(folder, { 'b.js': 'x\n' })
  git(folder, 'switch', '-q', 'feature')
  assert.throws(() => git(folder, 'merge', '-q', 'other'))
  write(folder, 'new.js', APP)
  git(folder, 'add', 'new.js')
  for (const file of ['a.js', 'new.js']) rmSync(join(folder, file))
  const { look, work } = await seen(folder, base)
  assert.deepEqual(look.files.map(({ path, state, isStaged, isUnstaged, isConflict }) => [path, state, isStaged, isUnstaged, isConflict]).sort(), [['a.js', '.D', false, true, false], ['b.js', 'AA', false, false, true], ['new.js', 'AD', true, true, false]])
  assert.deepEqual(work.files.map(({ path, from, status, isUndone = false }) => [path, from, status, isUndone]), [['a.js', null, 'A', true], ['b.js', 'app.js', 'R', false], ['new.js', null, 'M', true]])
  const { conflicts, unstaged } = await looseFiles(look)
  assert.deepEqual(conflicts.map(({ path }) => path), ['b.js'])
  assert.deepEqual(unstaged.map(({ path, status, added, removed }) => [path, status, added, removed]), [['a.js', 'D', 0, 10], ['new.js', 'D', 0, 10]])
})

test('reads without leaving a trace, and starts nothing that a repository asks for', async () => {
  const { folder, base } = newFeature()
  const trace = join(newFolder(), 'trace')
  const leaveTrace = `node -e "require('fs').writeFileSync('${trace.replaceAll('\\', '/')}', 'x')"`
  write(folder, '.gitattributes', '*.js diff=other\n')
  git(folder, 'config', 'diff.external', leaveTrace)
  git(folder, 'config', 'diff.other.textconv', leaveTrace)
  git(folder, 'config', 'diff.other.command', leaveTrace)
  commit(folder, { 'app.js': 'committed\n', 'image.png': Buffer.from([137, 80, 0, 1]), 'same.js': 'x\n' })
  write(folder, 'app.js', 'on disk\n')
  git(folder, 'config', 'core.fsmonitor', leaveTrace)
  // Somebody saved these again as they were. Git finds that out, and would write it down.
  for (const name of ['docs/guide.md', 'image.png', 'same.js']) utimesSync(join(folder, name), new Date(1000), new Date(1000))
  const before = everythingIn(folder)
  const { look, files } = await seen(folder, base)
  const { unstaged } = await looseFiles(look)
  await patchOf(look, { from: base, to: null }, files['app.js'])
  assert.deepEqual(everythingIn(folder), before)
  assert.throws(() => readFileSync(trace))
  assert.deepEqual([Object.values(files).map(({ path, isLoose }) => [path, isLoose]), unstaged.map(({ path }) => path)], [[['.gitattributes', false], ['app.js', true], ['image.png', false], ['same.js', false]], ['app.js']])
})

test('reads the same, whatever somebody likes to see in their terminal', async () => {
  const { folder, base } = newFeature()
  const about = ['Test <test@example.com> 1700000000 +0000'].flatMap((who) => [`author ${who}`, `committer ${who}`])
  // Git asks another program about a signature. This one only complains, and that's enough.
  const signature = ['gpgsig -----BEGIN PGP SIGNATURE-----', ' ', ' x', ' -----END PGP SIGNATURE-----']
  const signed = [`tree ${git(folder, 'rev-parse', 'HEAD^{tree}')}`, `parent ${base}`, ...about, ...signature, '', 'Título\n'].join('\n')
  const id = execFileSync('git', ['hash-object', '-t', 'commit', '-w', '--stdin'], { cwd: folder, input: signed, encoding: 'utf8' }).trim()
  git(folder, 'reset', '-q', '--hard', id)
  for (const [name, value] of [['log.showSignature', 'true'], ['gpg.program', 'git'], ['i18n.logOutputEncoding', 'ISO-8859-1'], ['color.ui', 'always'], ['status.showUntrackedFiles', 'no'], ['diff.noprefix', 'true']]) git(folder, 'config', name, value)
  write(folder, 'new.js', 'x\n')
  const { work, files } = await seen(folder, base)
  assert.deepEqual([work.commits.map((item) => [item.id, item.title]), Object.keys(files)], [[[id, 'Título']], ['new.js']])
})

test('work that somebody wrote again is only the same when nothing in it changed, not even a space', async () => {
  const folder = newRepo(join(newFolder(), 'api'))
  // Around the line that matters, these two parts look the same.
  const settings = (...isOn) => `title\n${isOn.map((value) => `[part]\na\nb\nc\nisOn = ${value}\nd\ne\nf\n`).join('')}`
  const base = commit(folder, { 'settings.ini': settings(false, false) })
  const on = (branch, start, files) => {
    git(folder, 'switch', '-qc', branch, start)
    return commit(folder, files)
  }
  const words = 'export const caption = "hello world"\n'
  const work = { 'caption.js': words, 'logo.bin': 'a\0b', 'settings.ini': settings(true, false) }
  const head = on('login', base, work)
  // Main got the same after somebody changed the same files, and that moved it.
  on('shared', base, { 'app.js': `zero\n${APP}`, 'settings.ini': settings(false, false).replace('title', 'a longer\ntitle') })
  git(folder, 'cherry-pick', head)
  const picked = git(folder, 'rev-parse', 'HEAD')
  const others = [
    on('space', base, { ...work, 'caption.js': words.replace('hello world', 'helloworld') }),
    on('end', base, { ...work, 'caption.js': words.replace('\n', '  \n') }),
    on('bytes', base, { ...work, 'logo.bin': 'a\0c' }),
    on('place', base, { ...work, 'settings.ini': settings(false, true) }),
    on('more', head, { 'more.js': 'x\n' })
  ]
  for (const there of [head, picked]) {
    assert.deepEqual(await Promise.all([head, ...others].map((id) => hasMoreThan(folder, { base, head: id }, there))), [false, true, true, true, true, true])
    assert.deepEqual(await Promise.all([head, ...others].map((id) => isPartOf(folder, { from: base, to: id }, { from: `${there}^`, to: there }))), [true, false, false, false, false, false])
  }
})

test('a program never hears about settings that would change its answers', async () => {
  const names = ['GIT_DIR', 'GIT_ICASE_PATHSPECS', 'GIT_LITERAL_PATHSPECS', 'GIT_ATTR_SOURCE', 'GIT_CONFIG_PARAMETERS', 'GIT_TRACE', 'GIT_SOMETHING_NEW', 'CLICOLOR_FORCE', 'GH_FORCE_TTY']
  // These only say where Git is, and what the person wants from it everywhere.
  const kept = ['GIT_EXEC_PATH', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_VALUE_0']
  for (const name of [...names, ...kept]) process.env[name] = '1'
  const { stdout } = await run(process.execPath, ['-p', 'Object.keys(process.env).join()'], { cwd: newFolder() })
  for (const name of [...names, ...kept]) delete process.env[name]
  const heard = stdout.trim().split(',')
  assert.deepEqual([...names, ...kept].filter((name) => heard.includes(name)), kept)
})

test("doesn't run a program that somebody put in the repository", async () => {
  const folder = newFolder('api')
  write(folder, process.platform === 'win32' ? 'git.exe' : 'git', 'not a program')
  const { error, stdout } = await run('git', ['--version'], { cwd: folder })
  assert.equal(error, null)
  assert.match(stdout, /^git version/)
})

test('says that a program is missing instead of failing', async () => {
  const { error } = await run('a-program-that-is-not-there', [], { cwd: newFolder() })
  assert.equal(error.code, 'ENOENT')
})
