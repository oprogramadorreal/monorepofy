import assert from 'node:assert/strict'
import { mkdirSync, rmSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { describe } from '../src/descriptions.mjs'
import { patchOf } from '../src/git.mjs'
import { report } from '../src/report.mjs'
import { outlineOf, patchFor } from '../src/review.mjs'
import { approvalOf, nextOf, notesOf, viewOf } from '../src/view.mjs'
import { commit, git, gitHub, home, isThere, linesOf, manyRepos, newFolder, newRepo, newTask, openSession, orcaProject, orcaProjects, pull, push, saveRun, write } from './helpers.mjs'

test('shows the work of every task, from the original folder and from any of them', async () => {
  const folder = manyRepos('api', 'web')
  const [one, two] = [newTask(folder, 'login', ['api', 'web']), newTask(folder, 'export', ['api', 'web'])]
  commit(join(one, 'api'), { 'login.js': 'x\n' }, 'Add the login')
  write(join(one, 'web'), 'form.js', 'x\n')
  write(join(two, 'web'), 'export.js', 'x\n')
  const expected = [['api login task login.js in task', 'web login task form.js in task'], ['web export task export.js in task']]
  const original = await openSession(folder).look()
  assert.deepEqual(linesOf(original).sort(), expected)
  assert.deepEqual(original.changes.map(({ isHere }) => isHere), [false, false])
  const fromTask = await openSession(one).look()
  assert.deepEqual(linesOf(fromTask).sort(), expected)
  assert.deepEqual(fromTask.changes.map(({ id, isHere }) => [id, isHere]).filter(([, isHere]) => isHere).length, 1)
  assert.deepEqual(fromTask.changes.find(({ isHere }) => isHere).untouched, [])
  assert.deepEqual(fromTask.changes.find(({ isHere }) => !isHere).untouched, ['api'])
})

test("a task only shows its own project, and nothing else from where its repositories are", async () => {
  const folder = manyRepos('api', 'web')
  const elsewhere = manyRepos('lib', 'tools', 'private')
  const shop = orcaProject(folder, { members: [join(folder, 'api'), join(folder, 'web'), join(elsewhere, 'lib'), join(elsewhere, 'tools')] })
  const task = newTask(elsewhere, 'login', ['lib', 'tools'], { project: shop.id })
  write(join(elsewhere, 'private'), 'PRIVATE.txt', 'x\n')
  write(join(folder, 'api'), 'notes.txt', 'x\n')
  write(join(task, 'lib'), 'login.js', 'x\n')
  const lookWith = async (projects) => {
    let asked = []
    const session = openSession(task, {}, { projects: async () => projects, ask: async (wanted) => ((asked = wanted.map(({ slug }) => slug)), { repos: new Map(), missing: [], problem: null }) })
    const found = await session.look()
    await session.askGitHub()
    return { said: report(found), asked: asked.sort(), isTask: found.changes.map(({ isHere }) => isHere) }
  }
  const { said, asked, isTask } = await lookWith([shop])
  assert.match(said, /^# shop\n4 repositories\..*\n\n## In this workspace\n### login\n[^]*login\.js[^]*## Not on a branch yet\n- api: 1 file not committed on main: notes\.txt/)
  assert.doesNotMatch(said, /private/i)
  assert.deepEqual([asked, isTask], [['example/api', 'example/lib', 'example/tools', 'example/web'], [true]])
  // Orca didn't answer.
  const alone = await lookWith(null)
  assert.match(alone.said, /^# login\n2 repositories\./)
  assert.doesNotMatch(alone.said, /private|notes/i)
  assert.deepEqual([alone.asked, alone.isTask], [['example/lib', 'example/tools'], [true]])
})

test('two projects can have the same repository, and each keeps its own tasks', async () => {
  const [one, two] = [manyRepos('api', 'lib'), manyRepos('web')]
  const other = orcaProject(two, { members: [join(two, 'web'), join(one, 'lib')] })
  orcaProject(one)
  const task = newTask(one, 'login', ['lib'], { project: other.id })
  write(join(task, 'lib'), 'login.js', 'x\n')
  const session = openSession(one)
  // It's still work in one of its repositories.
  assert.deepEqual(linesOf(await session.look()), [['lib login task login.js in task']])
  assert.deepEqual([one, two, task].map((folder) => session.hasPlace(folder)), [true, false, false])
  const fromTask = openSession(task)
  assert.deepEqual((await fromTask.look()).project.repos.map(({ name }) => name), ['lib', 'web'])
  assert.deepEqual([one, two, task].map((folder) => fromTask.hasPlace(folder)), [false, true, true])
})

/** Two projects that both have lib. The second one has a task that nobody in the first one has to know about. */
function twoProjects() {
  const [one, two] = [manyRepos('api', 'lib'), manyRepos('hush')]
  orcaProject(one)
  const theirs = orcaProject(two, { members: [join(two, 'hush'), join(one, 'lib')] })
  const task = newTask(two, 'topic', ['lib', 'hush'], { project: theirs.id, from: { lib: join(one, 'lib') } })
  const commits = ['lib', 'hush'].map((name) => ({ repo: name, id: commit(join(task, name), { [`${name}.js`]: 'x\n' }), branch: 'topic', base: git(join(task, name), 'rev-parse', 'main') }))
  /** Everything that somebody in the first project can read. */
  const saidIn = async (session) => {
    await session.look()
    await session.askGitHub()
    const { found } = session
    const names = { get: (root) => (root === task ? 'Workspace of Hush' : undefined) }
    return [report(found), ...found.changes.map(({ id }) => JSON.stringify(viewOf(found, { names, open: { id } })))].join('\n').replaceAll('\\\\', '\\')
  }
  return { one, two, task, commits, saidIn }
}

test("what another project works on is its own business, also in a repository that both have", async () => {
  const { one, two, task, commits, saidIn } = twoProjects()
  const rounds = [{ number: 1, result: 'approved', commits }]
  for (const status of ['running', 'approved', 'needs-human', 'stopped']) {
    for (const [workspace, some] of [[task, commits], [join(task, 'lib'), [{ ...commits[0], repo: '' }]]]) {
      const run = { workspace, title: 'Hush, nobody knows', status, rounds: status === 'running' ? [] : [{ ...rounds[0], commits: some, result: status === 'approved' ? 'approved' : 'blocked' }] }
      saveRun({ id: 'secret', ...run })
      const session = openSession(one, { 'example/api': [], 'example/lib': [] })
      const said = await saidIn(session)
      // The branch is in lib, where everybody can see it.
      assert.deepEqual([status, linesOf(session.found)], [status, [['lib topic task lib.js in task']]])
      assert.doesNotMatch(said, /hush/i)
      assert.ok(!said.includes(task))
      assert.match(said, /topic \(lib; in another project\)/)
      assert.deepEqual([approvalOf(session.found.changes[0]), nextOf(session.found.changes[0]).title], [null, 'Open a pull request for lib'])
    }
  }
  // In the project itself, all of it is there. And so it is when somebody opens the task.
  for (const opened of [two, task]) {
    saveRun({ id: 'secret', workspace: task, title: 'Hush, nobody knows', status: 'approved', rounds })
    const { changes: [change] } = await openSession(opened).look()
    assert.deepEqual([change.title, change.parts.map(({ repo }) => repo), approvalOf(change).title], ['Hush, nobody knows', ['hush', 'lib'], 'Approved by Codex'])
  }
  // Not even when something is wrong there.
  rmSync(join(one, 'lib/.git/worktrees/lib/HEAD'))
  const session = openSession(one)
  const said = await saidIn(session)
  assert.match(said, /Git can't read lib in another project\./)
  assert.ok(!said.includes(task) && !/hush/i.test(said))
})

test('what somebody in another project has a say in never looks ready here', async () => {
  const { one, two, task, commits: [lib, hush], saidIn } = twoProjects()
  const pulls = Object.fromEntries([lib, hush].map(({ repo, id, base }, index) => [`example/${repo}`, [pull({ number: index + 7, branch: 'topic', head: id, baseHead: base, repo: `example/${repo}`, from: `example/${repo}`, url: `https://github.com/example/${repo}/pull/${index + 7}` })]]))
  const nextIn = async (opened, others) => {
    const session = openSession(opened, pulls, others)
    const said = await saidIn(session)
    if (opened === one) assert.doesNotMatch(said, /hush/i)
    const [change] = session.found.changes
    const { tone, title, text } = nextOf(change)
    return [tone, title, text, ...change.parts.flatMap((part) => notesOf(part, change.parts)).map((note) => note.text).filter((note) => /project/.test(note))]
  }
  const elsewhere = (where, ...notes) => ['neutral', `lib #7 is part of another ${where}`, 'Look there before you merge it. Something else can have to go first.', ...notes]
  const ready = ['success', 'lib #7 is ready to merge', '']
  // It's in a task folder of the other project.
  assert.deepEqual(await nextIn(one), elsewhere('project'))
  assert.deepEqual(await nextIn(one, { projects: async () => null }), elsewhere('workspace'))
  assert.deepEqual((await nextIn(two)).slice(0, 2), ['success', 'hush #8 and lib #7 are ready to merge'])
  // An agent described it there. That still counts when the folder is gone.
  const checkouts = new Map(['hush', 'lib'].map((name) => [name, { branch: 'topic', isLoose: false }]))
  const { id: projectId } = orcaProject(two)
  await describe({ title: 'Hush, a description', repositories: [{ name: 'hush' }, { name: 'lib', after: ['hush'] }] }, { folder: two, projectId, task: 'task:x', by: 'Claude', checkouts })
  for (const [name, from] of [['lib', one], ['hush', two]]) git(join(from, name), 'worktree', 'remove', '--force', join(task, name))
  rmSync(task, { recursive: true })
  const also = 'An agent described this in another project too'
  assert.deepEqual(await nextIn(one), elsewhere('project', also))
  assert.deepEqual((await nextIn(two)).slice(0, 2), ['success', 'Merge hush #8 first'])
  // Unless that project isn't in Orca anymore.
  assert.deepEqual(await nextIn(one, { projects: async () => orcaProjects.filter(({ id }) => id !== projectId) }), ready)
  rmSync(join(home, '.monorepofy/changes'), { recursive: true })
  assert.deepEqual(await nextIn(one), ready)
  // A review there was about it too. What its result was is nobody's business here.
  const around = join(one, '..')
  const rounds = [{ number: 1, result: 'approved', commits: [{ ...lib, repo: 'shop/lib' }, { ...hush, repo: 'hush' }] }]
  for (const status of ['running', 'approved', 'needs-human']) {
    saveRun({ id: 'secret', workspace: around, title: 'Hush, nobody knows', status, rounds })
    assert.deepEqual(await nextIn(one), elsewhere('project', 'A task in another project is about this too'))
  }
  // Its folder is gone, so nobody can tell whose it was.
  saveRun({ id: 'secret', workspace: task, title: 'Hush, nobody knows', status: 'approved', rounds })
  assert.deepEqual(await nextIn(one), ready)
})

test("without a word from Orca, nobody knows whose task it is, so it keeps its secrets", async () => {
  const { one, saidIn, task, commits } = twoProjects()
  saveRun({ id: 'secret', workspace: task, title: 'Hush, nobody knows', status: 'approved', rounds: [{ number: 1, result: 'approved', commits }] })
  const said = await saidIn(openSession(one, {}, { projects: async () => null }))
  assert.match(said, /topic \(lib; in another workspace\)/)
  assert.ok(!said.includes(task) && !/hush/i.test(said))
})

test("a project in another one's folder keeps its tasks and descriptions too", async () => {
  const folder = manyRepos('api', 'web')
  const inner = join(folder, 'hush')
  mkdirSync(inner)
  for (const name of ['plans', 'money']) newRepo(join(inner, name))
  orcaProject(folder, { members: [join(folder, 'api'), join(folder, 'web')] })
  const hush = orcaProject(inner)
  // Another project can even have the same folder.
  const same = { id: 'same-folder', name: 'Hush too', folder, members: [{ name: 'api', folder: join(folder, 'api') }, { name: 'plans', folder: join(inner, 'plans') }] }
  git(join(folder, 'api'), 'switch', '-qc', 'topic')
  commit(join(folder, 'api'), { 'x.js': 'x\n' })
  const checkouts = new Map(['api', 'plans'].map((name) => [name, { branch: 'topic', isLoose: false }]))
  await describe({ title: 'Hush, a description', repositories: [{ name: 'api' }, { name: 'plans' }] }, { folder, projectId: same.id, task: 'task:x', by: 'Claude', checkouts })
  for (const [workspace, repos] of [[inner, { plans: { head: 'a', branch: 'main', changes: {} } }], [join(inner, 'plans'), undefined]]) saveRun({ workspace, title: 'Hush, a task', start: repos ? { repos } : { head: 'a', branch: 'main', changes: {} } })
  const others = { projects: async () => [...orcaProjects, same] }
  const found = await openSession(folder, {}, others).look()
  assert.doesNotMatch(report(found), /hush/i)
  assert.deepEqual([linesOf(found), found.looseRuns], [[['api topic name x.js in original']], []])
  assert.equal((await openSession(inner, {}, others).look()).project.id, hush.id)
  assert.equal((await openSession(inner, {}, others).look()).looseRuns.length, 2)
  // That project isn't in Orca anymore. Then the folder is all that anybody can go by.
  assert.match(report(await openSession(folder).look()), /Hush, a description/)
})

test("a task of one repository is there for every project that has it, but not for the ones around it", async () => {
  const { one, two } = twoProjects()
  const lib = join(one, 'lib')
  git(lib, 'switch', '-qc', 'faster')
  const about = (folder) => [{ number: 1, result: 'approved', commits: [{ repo: '', id: commit(folder, { 'x.js': 'x\n' }), branch: git(folder, 'branch', '--show-current'), base: git(folder, 'rev-parse', 'main') }] }]
  saveRun({ workspace: lib, title: 'A faster lib', status: 'approved', rounds: about(lib) })
  // Somebody has another repository in here, and that one isn't in any project.
  const hidden = newRepo(join(lib, '.cache/hush'))
  git(hidden, 'switch', '-qc', 'faster')
  saveRun({ workspace: hidden, title: 'Hush, nobody knows', status: 'approved', rounds: about(hidden) })
  for (const opened of [one, two]) {
    const { changes } = await openSession(opened).look()
    const { title, parts } = changes.find(({ parts: [{ branch }] }) => branch === 'faster')
    assert.deepEqual([title, parts.map(({ repo }) => repo)], ['A faster lib', ['lib']])
    assert.deepEqual(changes.filter((change) => change.title === 'Hush, nobody knows'), [])
  }
})

test('a patch is about the checkout and the branch that somebody looked at, and not about whatever is there now', async () => {
  const folder = manyRepos('api', 'web')
  const [api, there] = [join(folder, 'api'), join(folder, 'api-login')]
  git(api, 'worktree', 'add', '-qb', 'login', there)
  commit(there, { 'login.js': 'x\n' })
  write(there, 'login.js', 'mine\n')
  write(there, 'notes.txt', 'mine\n')
  const session = openSession(folder)
  const { changes: [change] } = await session.look()
  assert.deepEqual(session.seenFrom(folder).checkouts.map((item) => item.folder), [api, there, join(folder, 'web')])
  const patches = async () => (await Promise.all(['all', 'loose'].flatMap((view) => ['login.js', 'notes.txt'].map(async (path) => {
    const { parts: [{ id, groups: [group] }] } = await outlineOf(change, { view, session })
    return patchFor(change, { view, part: id, group: group.id, path }, session)
  })))).map(({ text, isMissing }) => (isMissing ? 'missing' : text.match(/^\+(?!\+)(.*)$/m)[1]))
  const all = (what) => Array(4).fill(what)
  assert.deepEqual(await patches(), all('mine'))
  // Git takes along what isn't committed, and then it's part of something else.
  git(there, 'switch', '-qc', 'other')
  assert.deepEqual(await patches(), all('missing'))
  git(there, 'switch', '-q', 'login')
  assert.deepEqual(await patches(), all('mine'))
  git(api, 'worktree', 'move', there, join(newFolder(), 'api'))
  git(api, 'worktree', 'add', '-qb', 'strange', there)
  commit(there, { 'login.js': 'x\n' })
  for (const path of ['login.js', 'notes.txt']) write(there, path, 'a password\n')
  const range = { from: change.parts[0].base, to: null }
  assert.deepEqual(await Promise.all(change.parts[0].files.map(async (file) => (await patchOf(change.parts[0], range, file)).isMissing)), [true, true])
})

test('a worktree that somebody made by hand is where they work, unless that is in the folder of another project', async () => {
  const { one, two } = twoProjects()
  const lib = join(one, 'lib')
  const around = join(one, '..')
  const placesIn = async (others = []) => {
    const { changes } = await openSession(one, {}, { projects: async () => [...orcaProjects, ...others] }).look()
    return changes.map(({ parts: [{ branch, place }] }) => [branch, place.name, place.elsewhere ?? null]).filter(([branch]) => branch !== 'topic').sort()
  }
  for (const [branch, folder] of [['a', join(two, 'lib-a')], ['b', join(around, 'lib-b')], ['c', join(one, 'lib-c')]]) {
    git(lib, 'worktree', 'add', '-qb', branch, folder)
    commit(folder, { 'x.js': 'x\n' })
  }
  assert.deepEqual(await placesIn(), [['a', null, 'another project'], ['b', 'lib-b', null], ['c', 'lib-c', null]])
  // A project can also be the folder of all the others. Then being in there says nothing.
  assert.deepEqual(await placesIn([{ id: 'all', name: 'all', folder: around, members: null }]), [['a', null, 'another project'], ['b', 'lib-b', null], ['c', 'lib-c', null]])
})

test("what Git can't read isn't lost, and nobody says that it's fine", async () => {
  const folder = manyRepos('api', 'web')
  const commits = ['api', 'web'].map((name) => {
    const repo = join(folder, name)
    const base = git(repo, 'rev-parse', 'main')
    git(repo, 'switch', '-qc', 'login')
    return { repo: name, id: commit(repo, { 'x.js': 'x\n' }), branch: 'login', base }
  })
  const pulls = { 'example/api': [pull({ branch: 'login', head: commits[0].id, baseHead: commits[0].base })], 'example/web': [] }
  rmSync(join(folder, 'web/.git/HEAD'))
  const now = async () => {
    const session = openSession(folder, pulls)
    await session.look()
    await session.askGitHub()
    const [change] = session.found.changes
    return [approvalOf(change), nextOf(change)].map((line) => line && `${line.tone}: ${line.title}. ${line.text}`)
  }
  saveRun({ workspace: folder, status: 'approved', rounds: [{ number: 1, result: 'approved', commits }] })
  assert.deepEqual(await now(), ["neutral: Approved by Codex. Git can't read web, so that can be different now.", "warning: Git can't read web. Run git status in it to see why."])
})

test("an approval can be for more than this project has, and then it says so", async () => {
  const folder = manyRepos('api', 'docs', 'web')
  orcaProject(folder, { members: [join(folder, 'api'), join(folder, 'web')] })
  const commits = ['api', 'docs', 'web'].map((name) => {
    const repo = join(folder, name)
    const base = git(repo, 'rev-parse', 'main')
    git(repo, 'switch', '-qc', 'login')
    const id = commit(repo, { 'x.js': 'x\n' })
    push(repo, 'login')
    return { repo: name, id, branch: 'login', base }
  })
  saveRun({ workspace: folder, status: 'approved', rounds: [{ number: 1, result: 'approved', commits }] })
  const pullIn = (name, index) => [pull({ number: index + 1, branch: 'login', head: commits[index].id, baseHead: commits[index].base, from: `example/${name}` })]
  const session = openSession(folder, { 'example/api': pullIn('api', 0), 'example/web': pullIn('web', 2) })
  const now = async () => {
    await session.look()
    await session.askGitHub()
    const [change] = session.found.changes
    const [approval, next] = [approvalOf(change), nextOf(change)]
    return [change.parts.map(({ repo }) => repo), `${approval.tone}: ${approval.title}. ${approval.text}`, `${next.tone}: ${next.title}`]
  }
  assert.deepEqual(await now(), [['api', 'web'], "neutral: Approved by Codex. It was also for docs, which isn't in this project.", 'neutral: api #1 and web #3 are ready to merge'])
  // One that's gone from the folder is something else: the work can be lost.
  rmSync(join(folder, 'docs'), { recursive: true })
  assert.deepEqual((await now())[1], "warning: Changed after the approval. What Codex approved in docs isn't here anymore.")
})

test('in a folder that Orca knows nothing about, the same branch name holds a change together', async () => {
  const folder = manyRepos('api', 'web', 'docs')
  for (const name of ['api', 'web']) {
    git(join(folder, name), 'switch', '-qc', 'login')
    write(join(folder, name), 'login.js', 'x\n')
  }
  write(join(folder, 'docs'), 'loose.md', 'x\n')
  const found = await openSession(folder).look()
  assert.deepEqual(linesOf(found), [['api login name login.js in original', 'web login name login.js in original']])
  assert.deepEqual(found.notOnABranch.map(({ repo, branch }) => [repo, branch]), [['docs', 'main']])
  assert.equal(found.changes[0].isGuess, true)
})

test("where nobody did anything yet, there's nothing to show, except the workspace that's open", async () => {
  const folder = manyRepos('api', 'web')
  const task = newTask(folder, 'search', ['api', 'web'])
  const byHand = join(folder, 'api-export')
  git(join(folder, 'api'), 'worktree', 'add', '-qb', 'export', byHand)
  git(join(folder, 'web'), 'switch', '-qc', 'login')
  const cardsIn = async (opened) => viewOf(await openSession(opened).look()).changes.map(({ title, next }) => `${title}: ${next.title}`)
  assert.deepEqual([await cardsIn(folder), await cardsIn(task), await cardsIn(byHand)], [[], ['search: Nothing changed yet'], ['api-export: Nothing changed yet']])
})

test("a task of Adversarial Collab that just started is in sight before it changes anything, wherever it works", async () => {
  const folder = manyRepos('api', 'web')
  const task = newTask(folder, 'search', ['api', 'web'])
  const over = newTask(folder, 'footer', ['web'])
  saveRun({ workspace: folder, title: 'Cancel an order', createdAt: Date.now() - 1000 })
  saveRun({ workspace: task, title: 'Find orders faster' })
  saveRun({ workspace: over, title: 'A new footer', status: 'stopped' })
  const shownIn = async (opened) => {
    const { changes, waiting } = viewOf(await openSession(opened).look())
    return [changes, waiting].map((all) => all.map(({ title }) => title).sort())
  }
  assert.deepEqual([await shownIn(folder), await shownIn(task)], [[[], ['Cancel an order', 'Find orders faster']], [['Find orders faster'], ['Cancel an order']]])
})

test('commits that are only here stay in sight, whatever is checked out', async () => {
  const folder = manyRepos('api', 'web')
  const api = join(folder, 'api')
  const session = openSession(folder)
  const looseNow = async () => (await session.look()).notOnABranch.map(({ repo, branch, files }) => `${repo} ${branch} ${files.map(({ path }) => path)}`)
  const older = git(api, 'rev-parse', 'main')
  commit(api, { 'forgotten.js': 'x\n' })
  assert.deepEqual(await looseNow(), ['api main forgotten.js'])
  git(api, 'switch', '-qc', 'login', older)
  assert.deepEqual(await looseNow(), ['api main forgotten.js'])
  // Nobody pushed this one either, and it has something that main doesn't.
  git(api, 'switch', '-qc', 'staging')
  commit(api, { 'try.js': 'x\n' })
  assert.deepEqual(await looseNow(), ['api main forgotten.js', 'api staging try.js'])
  git(api, 'switch', '-q', 'login')
  assert.deepEqual(await looseNow(), ['api main forgotten.js', 'api staging try.js'])
  // Once they're on a branch of their own, they aren't loose anymore.
  git(api, 'switch', '-qc', 'export', 'main')
  assert.deepEqual([await looseNow(), linesOf(session.found)], [['api staging try.js'], [['api export name forgotten.js in original']]])
  // A new branch that only starts there has nothing of its own yet.
  git(api, 'switch', '-qc', 'next', 'staging')
  assert.deepEqual(await looseNow(), ['api staging try.js'])
})

test('in a task folder, the branch belongs to the task, whatever its name is', async () => {
  const folder = manyRepos('api', 'web')
  const task = newTask(folder, 'release', ['api', 'web'])
  commit(join(task, 'api'), { 'notes.md': 'x\n' })
  const { changes, notOnABranch } = await openSession(folder).look()
  assert.deepEqual([linesOf({ changes }), notOnABranch], [[['api release task notes.md in task']], []])
})

test("a repository that Git can't read isn't one without changes", async () => {
  const folder = manyRepos('api', 'web')
  rmSync(join(folder, 'web/.git/HEAD'))
  const { quiet, problems } = viewOf(await openSession(folder).look())
  assert.deepEqual([quiet, problems], [['api'], ["Git can't read web. Run git status in it to see why."]])
})

test('a project can have a worktree in place of a repository, and then its tasks and the other checkouts are there too', async () => {
  const shop = manyRepos('api', 'lib')
  const client = join(shop, 'client')
  newRepo(join(client, 'web'))
  git(join(shop, 'lib'), 'worktree', 'add', '-qb', 'by-hand', join(client, 'lib'))
  const [outer, inner] = [['api', 'lib'].map((name) => join(shop, name)), ['web', 'lib'].map((name) => join(client, name))]
  const projects = [orcaProject(shop, { members: outer }), orcaProject(client, { members: inner })]
  const task = newTask(client, 'login', ['web', 'lib'], { project: projects[1].id })
  for (const [folder, file] of [[join(task, 'lib'), 'login.js'], [join(client, 'lib'), 'hand.js']]) commit(folder, { [file]: 'x\n' })
  write(join(shop, 'lib'), 'loose.js', 'x\n')
  const placesIn = ({ changes, notOnABranch }) => [...changes.flatMap(({ parts }) => parts), ...notOnABranch].filter(({ isEmpty }) => !isEmpty).map(({ repo, branch, files, place }) => `${repo} ${branch} ${files.map(({ path }) => path)}: ${place.elsewhere ?? place.kind}`).sort()
  for (const all of [projects, projects.toReversed()]) {
    for (const folder of [client, task]) assert.deepEqual(placesIn(await openSession(folder, {}, { projects: async () => all }).look()), ['lib by-hand hand.js: original', 'lib login login.js: task', 'lib main loose.js: another project'], folder)
    assert.deepEqual(placesIn(await openSession(shop, {}, { projects: async () => all }).look()), ['lib by-hand hand.js: another project', 'lib login login.js: another project', 'lib main loose.js: original'])
  }
})

test("it's the same project when somebody opens it through a link", async () => {
  const shop = manyRepos('api', 'web')
  const link = join(newFolder(), 'shop')
  symlinkSync(shop, link, 'junction')
  git(join(shop, 'api'), 'switch', '-qc', 'login')
  const id = commit(join(shop, 'api'), { 'login.js': 'x\n' })
  saveRun({ workspace: link, title: 'Fix the login', status: 'approved', rounds: [{ number: 1, result: 'approved', commits: [{ repo: 'api', id, branch: 'login', base: git(join(shop, 'api'), 'rev-parse', 'main') }] }] })
  const { changes } = await openSession(link, {}, { projects: async () => [orcaProject(shop)] }).look()
  assert.deepEqual(changes.map((change) => [change.title, change.isHere, approvalOf(change).text]), [['Fix the login', true, 'Exactly as it is now.']])
})

test('a repository can have all of its files in worktrees', async () => {
  const folder = manyRepos('web')
  const api = join(folder, 'api')
  git(folder, 'clone', '-q', '--bare', newRepo(join(newFolder(), 'api')), join(api, '.bare'))
  write(api, '.git', 'gitdir: ./.bare\n')
  git(api, 'config', 'user.name', 'Test')
  git(api, 'config', 'user.email', 'test@example.com')
  for (const name of ['login', 'export']) git(api, 'worktree', 'add', '-qb', name, join(api, name), 'main')
  commit(join(api, 'login'), { 'login.js': 'x\n' })
  write(join(api, 'export'), 'export.js', 'x\n')
  const session = openSession(folder, { 'example/api': [], 'example/web': [] })
  const found = await session.look()
  assert.deepEqual([linesOf(found).sort(), viewOf(found).problems], [[['api export name export.js in worktree'], ['api login name login.js in worktree']], []])
  git(api, 'worktree', 'remove', join(api, 'login'))
  assert.deepEqual(linesOf(await session.look()).sort(), [['api export name export.js in worktree'], ['api login name login.js']])
  // Git doesn't remember anything about the remote of such a clone, unless somebody tells it to.
  git(api, 'config', 'remote.origin.url', 'https://github.com/example/api.git')
  const notesNow = async () => {
    await session.look()
    await session.askGitHub({ isUrgent: true })
    const { parts } = session.found.changes.find(({ parts: [{ branch }] }) => branch === 'login')
    return notesOf(parts[0], parts).map(({ text }) => text)
  }
  assert.deepEqual(await notesNow(), ["Nobody here knows if it's pushed"])
  git(api, 'config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*')
  assert.deepEqual(await notesNow(), ['Not pushed'])
})

test('asks GitHub again sooner while something is moving there', async () => {
  const folder = manyRepos('api', 'web')
  git(join(folder, 'api'), 'switch', '-qc', 'login')
  const head = commit(join(folder, 'api'), { 'login.js': 'x\n' })
  const session = openSession(folder)
  const nextNow = async () => nextOf((await session.look()).changes[0]).title
  // The first answer takes a moment, and that's something else than no answer.
  assert.equal(await nextNow(), 'Asking GitHub about api')
  await session.askGitHub({ now: 1000 })
  assert.equal(await nextNow(), 'No word from GitHub about api')
  const answer = (state) => (session.others.ask = gitHub({ 'example/api': [pull({ branch: 'login', head, checks: { state, failed: [] } })], 'example/web': [] }))
  const asks = async (...times) => {
    const asked = []
    for (const now of times) if (await session.askGitHub({ now })) asked.push(now)
    return asked
  }
  answer('waiting')
  assert.deepEqual(await asks(100_000, 110_000, 121_000), [100_000, 121_000])
  answer('running')
  assert.deepEqual(await asks(142_000, 163_000), [142_000, 163_000])
  answer('passed')
  assert.deepEqual(await asks(184_000, 205_000, 245_000), [184_000, 245_000])
})

test('only reads again what changed, and always notices a branch', async () => {
  const folder = manyRepos('api', 'web')
  const [api, web] = ['api', 'web'].map((name) => join(folder, name))
  const session = openSession(folder)
  await session.look()
  write(api, 'loose.js', 'x\n')
  write(web, 'loose.js', 'x\n')
  assert.equal(session.touch(join(api, 'loose.js')), true)
  assert.equal(session.touch(join(folder, 'notes.txt')), false)
  assert.deepEqual((await session.look({ isWatched: true })).notOnABranch.map(({ repo }) => repo), ['api'])
  // Nobody said anything about this one.
  git(web, 'switch', '-qc', 'login')
  const found = await session.look({ isWatched: true })
  assert.deepEqual([found.notOnABranch.map(({ repo }) => repo), linesOf(found)], [['api'], [['web login name loose.js in original']]])
  const task = newTask(folder, 'export', ['api'])
  write(join(task, 'api'), 'export.js', 'x\n')
  assert.equal((await session.look({ isWatched: true })).changes.length, 2)
})

test('notices a fetch, because what a pull request has can be here since', async () => {
  const [folder, elsewhere] = [manyRepos('api', 'web'), manyRepos('api')]
  const [api, theirs] = [folder, elsewhere].map((parent) => join(parent, 'api'))
  git(theirs, 'switch', '-qc', 'export')
  const head = commit(theirs, { 'export.js': 'x\n' })
  const session = openSession(folder, { 'example/api': [pull({ branch: 'export', head })], 'example/web': [] })
  await session.look()
  await session.askGitHub()
  assert.deepEqual(linesOf(session.found), [['api export name ']])
  git(api, 'fetch', '-q', theirs, 'export')
  assert.deepEqual(linesOf(await session.look({ isWatched: true })), [['api export name export.js']])
})

test('as long as nothing changes, another look starts no program', async (t) => {
  const folder = manyRepos('api', 'web')
  const api = join(folder, 'api')
  const [main, gone] = [git(api, 'rev-parse', 'main'), (letter) => letter.repeat(40)]
  // A branch can have nothing in common with the others.
  git(api, 'switch', '-q', '--orphan', 'pages')
  commit(api, { 'index.html': 'x\n' })
  git(api, 'switch', '-q', 'main')
  // And after a while, Git throws away what isn't on a branch anymore, also when a review was about it.
  const review = (branch, id, base) => [{ number: 1, result: 'approved', commits: [{ repo: 'api', id, branch, base }] }]
  saveRun({ workspace: folder, status: 'approved', rounds: review('login', gone('a'), gone('b')) })
  saveRun({ workspace: folder, goal: 'current-branch', status: 'approved', rounds: review('main', gone('c'), main) })
  const session = openSession(folder, { 'example/api': [], 'example/web': [] })
  await session.look()
  await session.askGitHub()
  await session.look({ isWatched: true })
  // Every Git that starts writes something in here.
  const log = join(newFolder(), 'started.txt')
  const settings = write(home, '.gitconfig', `[trace2]\n\tnormalTarget = ${JSON.stringify(log.replaceAll('\\', '/'))}\n`)
  t.after(() => rmSync(settings))
  await session.look({ isWatched: true })
  assert.equal(isThere(log), false)
  session.touch(write(api, 'loose.js', 'x\n'))
  await session.look({ isWatched: true })
  assert.equal(isThere(log), true)
})

test('still knows every branch after Git put them all in one file', async () => {
  const folder = manyRepos('api', 'web')
  const api = join(folder, 'api')
  git(api, 'switch', '-qc', 'login')
  commit(api, { 'login.js': 'x\n' })
  const session = openSession(folder)
  const before = linesOf(await session.look())
  git(api, 'pack-refs', '--all')
  const found = await session.look({ isWatched: true })
  assert.deepEqual([linesOf(found), viewOf(found).problems], [before, []])
})
