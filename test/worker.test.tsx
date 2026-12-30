// Run with `orca plugin test .`: these need the worker host that Orca ships.
import { afterEach, assert, mockHost, mountWorker, test, type TestWorker } from 'orca/testing'
import { canWatch } from '../src/watch.mjs'
import { deactivate, workerWith } from '../src/worker.mjs'
import { commit, git, gitHub, home, isThere, leadElsewhere, manyRepos, newFolder, newRemote, newRepo, newTask, newWorktree, orcaGroup, orcaProject, orcaProjects, pull, read, remove, write } from './helpers.mjs'

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

let worker: TestWorker
afterEach(() => worker?.deactivate())

/** What an agent gets when it opens. */
type Asked = { folder: string; prompt: string }

/** A worker, and one of Orca's workspaces for each folder. The first one is in front. */
async function open(paths: string[], { pulls = {}, hostId = 'local', openAgent = async (_: Asked) => ({ isAsked: true, name: 'Claude' }), projects = (): object[] | null => orcaProjects } = {}) {
  const cli = { panelsOpened: 0, openPanel: async () => cli.panelsOpened++ < 9, projectsInOrca: async () => projects(), openAgent, agentsInOrca: async () => [], effortsOf: async () => ({ model: null, efforts: [] }) }
  const workspaces = paths.map((path, index) => ({ id: `identity:${index}`, kind: 'worktree', name: `Workspace ${index}`, path, branch: 'main', hostId }))
  const host = mockHost({
    results: {
      'workspace.list': { workspaces, truncated: false },
      'workspace.readContext': { workspaceId: 'identity:0', branch: 'main', displayName: 'Workspace 0', terminals: [] },
      'workspace.open': { opened: true },
      'editor.open': { opened: true },
      'commands.run': { ran: true },
      'statusBar.update': { ok: true }
    }
  })
  worker = await mountWorker({ default: workerWith(cli, { ask: gitHub(pulls), runs: async () => [], askRequests: async () => ({ login: 'ana', pulls: [], more: 0, problem: null }) }), deactivate }, { host })
  return { cli, host, workspaces }
}

async function until(isTrue: () => boolean) {
  for (let i = 0; i < 200 && !isTrue(); i++) await sleep(25)
  assert.ok(isTrue(), 'it never happened')
}

/** A task with one committed file in one repository, and one that isn't in the other. */
function newWork() {
  const folder = manyRepos('api', 'web')
  const root = newTask(folder, 'login', ['api', 'web'])
  const head = commit(`${root}/api`, { 'login.js': 'x\n' }, 'Add the login')
  write(`${root}/web`, 'form.js', 'y\n')
  return { folder, root, head }
}
const isChanged = ({ event }: { event: string }) => event === 'changed'

test('opens a review of a change, and shows, marks and opens its files', async () => {
  const { folder, root } = newWork()
  const { host } = await open([root, folder])
  const { workspace, view } = await worker.request('look', {})
  assert.deepEqual([workspace?.name, view?.changes.map(({ title, repos }) => [title, repos])], ['Workspace 0', [['Workspace 0', ['api', 'web']]]])
  const [card] = view!.changes
  await worker.request('openReview', { id: card.id, parts: [], path: 'form.js' })
  assert.deepEqual(host.callsOf('editor.open')[0], { workspaceId: 'identity:0', path: 'api/.orca/monorepofy/Review.monorepofy' })

  const text = read(root, 'api/.orca/monorepofy/Review.monorepofy')
  const outline: any = await worker.request('review.load', { text, view: 'all' })
  assert.deepEqual(outline.parts.map((part: any) => [part.repo, part.groups[0].files.map(({ path, seen }: any) => [path, seen])]), [['api', [['login.js', 'new']]], ['web', [['form.js', 'new']]]])
  assert.equal(outline.shown.path, 'form.js')
  const file = { text, view: 'all', part: outline.parts[1].id, group: 'all', path: 'form.js' }
  assert.match((await worker.request('review.patch', { ...file, isWhole: false }) as any).text, /^\+y$/m)
  await worker.request('review.mark', { ...file, isViewed: true })
  assert.equal((await worker.request('review.load', { text, view: 'all' }) as any).parts[1].groups[0].files[0].seen, 'viewed')
  assert.equal((await worker.request('look', {})).view?.changes[0].size.viewed, 1)
  await worker.request('review.open', file)
  assert.deepEqual(host.callsOf('editor.open').at(-1), { workspaceId: 'identity:0', path: 'web/form.js' })
  await assert.rejects(worker.request('review.patch', { ...file, path: '../../secret', isWhole: false }), /isn't part of the change/)
  assert.deepEqual(worker.refusals, [])
})

test('a file that somebody presses is in the review, however many come before it', async () => {
  const { folder, root } = newWork()
  write(`${root}/api`, 'login.js', 'x\nagain\n')
  for (let i = 0; i < 3000; i++) write(`${root}/api`, `a/${i}.js`, 'x\n')
  git(`${root}/api`, 'add', 'a')
  await open([root, folder])
  const [card] = (await worker.request('look', {})).view!.changes
  const [api] = (await worker.request('look', { open: { id: card.id, parts: [] } })).view!.detail!.parts
  const inReview = async (path: string | null) => {
    await worker.request('openReview', { id: card.id, parts: [], view: 'loose', part: api.id, path })
    const { parts: [{ groups }] }: any = await worker.request('review.load', { text: read(root, 'api/.orca/monorepofy/Review.monorepofy'), view: 'loose' })
    return groups.map(({ title, files, moreFiles }: any) => [title, files.length, moreFiles, files.some((file: any) => file.path === path)])
  }
  assert.deepEqual(await inReview('login.js'), [['Staged', 2999, 1, false], ['Not staged', 1, 0, true]])
  assert.deepEqual(await inReview(null), [['Staged', 3000, 0, false], ['Not staged', 0, 1, false]])
})

test('a file that somebody committed and changed again shows only the new lines where they are not committed', async () => {
  const { folder, root } = newWork()
  write(`${root}/api`, 'login.js', 'x\nagain\n')
  await open([root, folder])
  const look = async () => (await worker.request('look', { open: { id: card.id, parts: [] } })).view!.detail!
  const [card] = (await worker.request('look', {})).view!.changes
  const { uncommitted, parts: [api, web] } = await look()
  const names = ({ files }: { files: { path: string; added: number }[] }) => files.map(({ path, added }) => `${path} +${added}`)
  assert.deepEqual([uncommitted, names(api.loose), names(api.committed), names(web.loose), names(web.committed)], [2, ['login.js +1'], ['login.js +1'], ['form.js +1'], []])
  assert.ok(!api.notes.some(({ text }) => /not committed/.test(text)), 'the list says it already')

  await worker.request('openReview', { id: card.id, parts: [], view: 'loose', part: api.id, path: 'login.js' })
  const text = read(root, 'api/.orca/monorepofy/Review.monorepofy')
  assert.equal(JSON.parse(text).view, 'loose')
  const patchIn = async (view: string, group: string) => ((await worker.request('review.patch', { text, view, part: api.id, group, path: 'login.js', isWhole: false })) as { text: string }).text.split('\n').filter((line) => /^[+-][^+-]/.test(line))
  assert.deepEqual([await patchIn('loose', 'unstaged'), await patchIn('committed', 'committed'), await patchIn('all', 'all')], [['+again'], ['+x'], ['+x', '+again']])
  // Whoever read only the new lines still has the commit in front of them.
  await worker.request('review.mark', { text, view: 'loose', part: api.id, group: 'unstaged', path: 'login.js', isViewed: true })
  const seen = async () => (({ loose, committed, size }) => [loose.files[0].seen, committed.files[0].seen, size.viewed])((await look()).parts[0])
  assert.deepEqual(await seen(), ['viewed', 'new', 0])
  await worker.request('review.mark', { text, view: 'committed', part: api.id, group: 'committed', path: 'login.js', isViewed: true })
  assert.deepEqual(await seen(), ['viewed', 'viewed', 1])
  assert.deepEqual(worker.refusals, [])
})

test('writes nothing when the workspace leads somewhere else than when somebody saw it', async () => {
  const [folder, theirs] = [manyRepos('api', 'web'), newRepo(`${newFolder()}/api`)]
  const api = orcaProject(folder).members[0].folder
  write(api, 'login.js', 'x\n')
  // Windows never moves a folder that the worker watches, but a link to it can change.
  const opened = newFolder()
  leadElsewhere(opened, api)
  await open([opened])
  const { view } = await worker.request('look', {})
  leadElsewhere(opened, theirs)
  await assert.rejects(worker.request('openReview', { id: view!.loose[0].id, parts: [] }), /isn't the same folder as at the last look/)
  assert.equal(isThere(`${theirs}/.orca`), false)
})

test("a review file from somebody else can't show a folder that isn't a workspace", async () => {
  const { root } = newWork()
  const secret = newWork()
  await open([root])
  const load = (text: string) => worker.request('review.load', { text, view: 'all' })
  await assert.rejects(load(JSON.stringify({ workspace: secret.root, id: 'task:x', parts: [] })), /no longer open in Orca/)
  await assert.rejects(load('hello'), /doesn't say what to review/)
  await assert.rejects(load(JSON.stringify({ workspace: root, id: 'task:nothing', parts: [] })), /nothing left to review/)
})

test('looks nowhere outside of this computer', async () => {
  const { host } = await open([newFolder()], { hostId: 'ssh:server' })
  const { reviews, ...rest } = await worker.request('look', {})
  assert.deepEqual(rest, { workspace: { id: 'identity:0', name: 'Workspace 0', isOnThisComputer: false }, view: null, job: null, againInMs: canWatch ? 30_000 : 5_000, isForReviews: false })
  await assert.rejects(worker.request('openReview', { id: 'x', parts: [] }), /only works with projects on this computer/)
  await assert.rejects(worker.request('act', { workspaceId: 'identity:0', action: 'fetch', isOne: false, sure: [], repos: [] }), /only works with projects on this computer/)
  assert.deepEqual(host.callsOf('editor.open'), [])
})

test('says when an agent changed something, and when GitHub answered', async () => {
  const { folder, root, head } = newWork()
  const pulls = { 'example/api': [pull({ branch: 'login', head })], 'example/web': [] }
  await open([root, folder], { pulls })
  const { view } = await worker.request('look', {})
  assert.equal(view?.changes[0].pulls.all, 0)
  await until(() => worker.posts.some(isChanged))
  assert.equal((await worker.request('look', {})).view?.changes[0].pulls.all, 1)
  if (!canWatch) return
  await sleep(1500)
  const before = worker.posts.filter(isChanged).length
  write(`${root}/api`, 'more.js', 'x\n')
  await until(() => worker.posts.filter(isChanged).length > before)
  assert.equal((await worker.request('look', {})).view?.changes[0].size.files, 3)
})

test('notices what happens in a repository that is outside of the folder', async () => {
  if (!canWatch) return
  const [folder, elsewhere] = [manyRepos('api'), newRepo(newFolder('lib'))]
  orcaProject(folder, { members: [elsewhere] })
  await open([folder])
  await worker.request('look', {})
  await sleep(1500)
  const before = worker.posts.filter(isChanged).length
  write(elsewhere, 'more.js', 'x\n')
  await until(() => worker.posts.filter(isChanged).length > before)
  assert.deepEqual((await worker.request('look', {})).view?.loose.map(({ repo }) => repo), ['lib'])
})

test('the page hears about what the panel found first', async () => {
  const { root } = newWork()
  await open([root])
  await worker.request('look', {})
  await sleep(100)
  const before = worker.posts.filter(isChanged).length
  write(`${root}/api`, 'more.js', 'x\n')
  // Pressing the button is quicker than the computer telling about a new file.
  assert.equal((await worker.request('look', { isRefresh: true })).view?.changes[0].size.files, 3)
  assert.ok(worker.posts.filter(isChanged).length > before)
})

test('the panel in one workspace and a review in another leave each other alone', async () => {
  const { folder, root } = newWork()
  await open([root, folder])
  const [inTask, inFolder] = ['identity:0', 'identity:1'].map((workspaceId) => () => worker.request('look', { workspaceId }))
  const { view } = await inTask()
  await worker.request('openReview', { workspaceId: 'identity:0', id: view!.changes[0].id, parts: [] })
  const text = read(root, 'api/.orca/monorepofy/Review.monorepofy')
  const inReview = () => worker.request('review.load', { text, view: 'all' })
  await inFolder()
  // The answer from GitHub is news for both.
  await sleep(1500)
  await Promise.all([inReview(), inFolder()])
  const before = worker.posts.filter(isChanged).length
  for (let i = 0; i < 3; i++) {
    const [, fromFolder, fromTask] = await Promise.all([inReview(), inFolder(), inTask()])
    assert.deepEqual([fromFolder, fromTask].map(({ view }) => [view?.project.isTask, view?.changes[0].isHere]), [[false, false], [true, true]])
  }
  assert.equal(worker.posts.filter(isChanged).length, before)
})

test('goes to the workspace of a change before it opens Source Control', async () => {
  const { folder, root } = newWork()
  const { cli, host } = await open([folder, root])
  await worker.request('openSourceControl', { root })
  assert.deepEqual(host.calls.filter(({ method }) => /open|run/.test(method)).map(({ method, params }) => [method, params]), [['workspace.open', { workspaceId: 'identity:1' }], ['commands.run', { action: 'sidebar.sourceControl.toggle' }]])
  await worker.request('openSourceControl', {})
  assert.equal(host.callsOf('workspace.open').length, 1)
  await assert.rejects(worker.request('openWorkspace', { root: newFolder() }), /doesn't have this folder as a workspace/)
  await worker.command('open')
  assert.equal(cli.panelsOpened, 1)
})

test("puts the agents' server where Orca looks for it, and does it again when a tab opens", async () => {
  await open([newFolder()])
  const isMine = () => isThere(`${home}/.monorepofy/mcp.mjs`) && /"file:\/\/.*\/src\/mcp\.mjs"/.test(read(home!, '.monorepofy/mcp.mjs'))
  await until(isMine)
  write(home!, '.monorepofy/mcp.mjs', 'await import("file:///another/copy.mjs")\n')
  await worker.emit('workspace.changed', { context: null })
  await until(isMine)
})

// ---- Fetching, pulling and other branches --------------------------------------------------------

/** A folder with two repositories that somebody else works on too. */
function newShared() {
  const folder = manyRepos('api', 'web')
  const [api, web] = ['api', 'web'].map((name) => {
    const others = newRemote(`${folder}/${name}`)
    git(`${folder}/${name}`, 'branch', '-q', '-u', 'origin/main')
    return others
  })
  const branches = () => ['api', 'web'].map((name) => git(`${folder}/${name}`, 'branch', '--show-current'))
  return { folder, api, web, branches }
}
const workspaceId = 'identity:0'
const rowsOf = async () => (await worker.request('look', {})).view!.repositories.rows
const rowsFor = <T extends { repo: string }>(rows: T[], names: string[]) => names.map((name) => rows.find(({ repo }) => repo === name)!)
/** What the panel sends when somebody presses a button about these. */
const wish = async (action: 'fetch' | 'pull' | 'switch', to: string | null = null, names = ['api', 'web'], isOne = false) => {
  const rows = await rowsOf()
  return { workspaceId, action, isOne, sure: [], repos: rowsFor(rows, names).map(({ repo, folder, mark }) => ({ repo, folder, mark, ...(to && { to }) })) }
}
const progress = () => worker.posts.filter(({ event }) => event === 'progress').map(({ payload }) => (payload as any).job)
/** Waits for the end of what somebody started, and says what the panel shows then. */
async function ended() {
  await until(() => progress().at(-1)?.isRunning === false)
  return (await worker.request('look', {})).job!
}

test('fetches and pulls every repository on its branch, and says how far it is', async () => {
  const { folder, api, web } = newShared()
  await open([folder])
  const head = api.pushTheirs('main', { 'new.js': 'x\n' })
  web.pushTheirs('main', { 'new.js': 'x\n' })
  write(`${folder}/web`, 'app.js', 'mine\n')
  const { job, question } = await worker.request('act', await wish('fetch'))
  assert.deepEqual([job?.isRunning, job?.total, question], [true, 2, null])
  assert.deepEqual([(await ended()).title, (await rowsOf()).map(({ repo, notes }) => [repo, ...notes.map(({ text }) => text)])], ['2 fetched', [['api', '1 to pull'], ['web', '1 file not committed', '1 to pull']]])
  const before = progress().length
  await worker.request('act', await wish('pull'))
  // Somebody can press twice, and then it's still only once.
  assert.equal((await worker.request('act', await wish('pull')).catch(({ message }) => message)).question, null)
  await until(() => progress().length > before && progress().at(-1)?.isRunning === false)
  const done = (await worker.request('look', {})).job!
  assert.deepEqual([done.tone, done.title, done.fine, done.open], ['warning', '1 updated · 1 skipped', [{ repo: 'api', text: '1 new commit' }], [{ repos: ['web'], tone: 'warning', text: '1 file not committed. To pull it anyway, press it in the list.' }]])
  assert.equal(git(`${folder}/api`, 'rev-parse', 'HEAD'), head)
  assert.deepEqual((await rowsOf()).find(({ repo }) => repo === 'api')?.notes, [])
  await worker.request('forget', { workspaceId })
  assert.equal((await worker.request('look', {})).job, null)
  assert.deepEqual(worker.refusals, [])
})

test('has the default agent sum up what a pull brought, and only once at a time', async () => {
  const { folder, api, web } = newShared()
  const asked: Asked[] = []
  let answer = () => {}
  await open([folder], { openAgent: (about) => new Promise((resolve) => { asked.push(about); answer = () => resolve({ isAsked: true, name: 'Claude' }) }) })
  const from = git(`${folder}/api`, 'rev-parse', 'HEAD')
  api.pushTheirs('main', { 'new.js': 'x\n' })
  const to = api.pushTheirs('main', { 'new.js': 'y\n' })
  await worker.request('act', await wish('pull'))
  const { at, summary } = await ended()
  assert.deepEqual(summary, { state: 'none', problem: '' })
  // What comes in later is about another pull, also when this one is still what the panel shows.
  web.pushTheirs('main', { 'new.js': 'x\n' })
  git(`${folder}/web`, 'pull', '-q')
  const first = worker.request('summarize', { workspaceId, at })
  await until(() => asked.length > 0)
  assert.equal((await worker.request('summarize', { workspaceId, at })).summary?.state, 'opening')
  assert.equal((await worker.request('look', {})).job?.summary?.state, 'opening')
  answer()
  assert.deepEqual((await first).summary, { state: 'open', problem: '' })
  assert.deepEqual([asked.length, asked[0].folder, asked[0].prompt.split('\n').filter((line) => /^- .+\.\./.test(line))], [1, folder, [`- api: 2 commits on main, ${from}..${to}`]])
  await assert.rejects(worker.request('summarize', { workspaceId, at: at - 1 }), /Nobody knows this pull anymore/)
  await worker.request('forget', { workspaceId })
  await assert.rejects(worker.request('summarize', { workspaceId, at }), /Nobody knows this pull anymore/)
  assert.equal(asked.length, 1)
  assert.deepEqual(worker.refusals, [])
})

test('says next to the pull why no agent opened, or that it can need help', async () => {
  const { folder, api } = newShared()
  const answers = [async () => { throw new Error('Choose a default agent first.') }, async () => ({ isAsked: false, name: 'Claude' }), async () => { throw new Error('Try again.') }]
  await open([folder], { openAgent: () => answers.shift()!() })
  api.pushTheirs('main', { 'new.js': 'x\n' })
  await worker.request('act', await wish('pull'))
  const { at } = await ended()
  const next = async () => (await worker.request('summarize', { workspaceId, at })).summary
  assert.deepEqual(await next(), { state: 'none', problem: 'Choose a default agent first.' })
  assert.deepEqual((await worker.request('look', {})).job?.summary, { state: 'none', problem: 'Choose a default agent first.' })
  const { state, problem } = (await next())!
  assert.deepEqual([state, /Look at its tab/.test(problem)], ['open', true])
  assert.deepEqual(await next(), { state: 'open', problem: 'Try again.' })
})

test('forgets a pull once the workspace has another folder, and asks nobody about it', async () => {
  const { folder, api } = newShared()
  const other = newShared().folder
  const asked: Asked[] = []
  // Windows never moves a folder that the worker watches, but a link to it can change.
  const opened = newFolder()
  leadElsewhere(opened, folder)
  const { workspaces } = await open([opened], { openAgent: async (about) => (asked.push(about), { isAsked: true, name: 'Claude' }) })
  // Orca can also give the same workspace another path, and then the old folder is still there.
  for (const [text, change] of [['x\n', () => (workspaces[0].path = other)], ['y\n', () => leadElsewhere(opened, other)]] as const) {
    workspaces[0].path = opened
    api.pushTheirs('main', { 'new.js': text })
    await worker.request('act', await wish('pull'))
    const { at, summary } = await ended()
    assert.equal(summary?.state, 'none')
    change()
    assert.equal((await worker.request('look', {})).job, null)
    await assert.rejects(worker.request('summarize', { workspaceId, at }), /Nobody knows this pull anymore/)
  }
  assert.deepEqual(asked, [])
})

test('asks nobody about a repository that is not the same one anymore', async () => {
  const { folder, api } = newShared()
  const asked: Asked[] = []
  await open([folder], { openAgent: async (about) => (asked.push(about), { isAsked: true, name: 'Claude' }) })
  api.pushTheirs('main', { 'new.js': 'x\n' })
  await worker.request('act', await wish('pull'))
  const { at } = await ended()
  remove(`${folder}/api/.git`)
  const { summary } = await worker.request('summarize', { workspaceId, at })
  assert.deepEqual([summary, asked], [{ state: 'none', problem: "Somebody moved or replaced a repository since this pull, so an agent can't read what came in." }, []])
})

test('good news that somebody can have summed up stays, and other good news goes', async () => {
  const { folder, api } = newShared()
  await open([folder])
  const { now } = Date
  const later = async () => {
    Date.now = () => now() + 10 * 60_000
    const { job } = await worker.request('look', {}).finally(() => (Date.now = now))
    return job?.title ?? null
  }
  await worker.request('act', await wish('fetch'))
  await ended()
  assert.equal(await later(), null)
  api.pushTheirs('main', { 'new.js': 'x\n' })
  const before = progress().length
  await worker.request('act', await wish('pull'))
  await until(() => progress().length > before && progress().at(-1)?.isRunning === false)
  assert.equal(await later(), '1 updated · 1 had nothing new')
})

test('sends all of them to their main branch after a yes, and one of them to a branch from the remote', async () => {
  const { folder, api, branches } = newShared()
  await open([folder])
  for (const name of ['api', 'web']) git(`${folder}/${name}`, 'switch', '-qc', 'login')
  const { question } = await worker.request('act', await wish('switch', 'main'))
  assert.deepEqual([question?.title, question?.moves, branches()], ['Switch 2 repositories to main?', [{ repo: 'api', text: 'login → main' }, { repo: 'web', text: 'login → main' }], ['login', 'login']])
  await worker.request('act', { workspaceId, ...question!.ask! })
  assert.deepEqual([(await ended()).title, branches()], ['2 switched', ['main', 'main']])

  api.pushTheirs('theirs', { 'theirs.js': 'x\n' })
  git(`${folder}/api`, 'fetch', '-q')
  const { branches: some } = await worker.request('branches', { workspaceId, repo: 'api' })
  assert.deepEqual(some.map(({ name, remote, isCurrent }) => [name, remote, isCurrent]).sort(), [['login', null, false], ['main', null, true], ['theirs', 'origin', false]])
  const before = progress().length
  await worker.request('act', await wish('switch', 'theirs', ['api'], true))
  await until(() => progress().length > before && progress().at(-1)?.isRunning === false)
  assert.deepEqual([(await worker.request('look', {})).job?.text, branches()], ['main → theirs', ['theirs', 'main']])
})

/** Opens a folder and web in it, and says how to change what Orca knows about the agents in each. */
async function openBoth(folder: string) {
  const { host } = await open([folder, `${folder}/web`])
  const work = (...states: (string | null)[]) => host.respond('workspace.list', {
    workspaces: [folder, `${folder}/web`].map((path, index) => ({ id: `identity:${index}`, kind: 'folder', name: `Workspace ${index}`, path, branch: null, hostId: 'local', ...(states[index] && { status: { state: states[index], unread: false, terminalCount: 1, lastActivityAt: null } }) })), truncated: false, statusTruncated: states.includes(null)
  })
  return { host, work }
}

test('leaves branches alone while an agent is at work there, unless somebody says yes', async () => {
  const { folder, branches } = newShared()
  const { host, work } = await openBoth(folder)
  // Orca can leave out what it doesn't know.
  work('inactive', null)
  assert.equal((await worker.request('act', await wish('pull'))).question?.confirm, 'Pull anyway')
  work('permission', 'inactive')
  assert.equal((await worker.request('act', await wish('pull'))).question?.confirm, 'Pull anyway')
  for (const name of ['api', 'web']) git(`${folder}/${name}`, 'switch', '-qc', 'login')
  const all = await worker.request('act', await wish('switch', 'main'))
  assert.deepEqual([all.question?.title, all.question?.ask], ['An agent is at work here', null])
  const one = await worker.request('act', await wish('switch', 'main', ['api'], true))
  assert.deepEqual([one.question?.confirm, one.question?.ask?.sure], ['Switch anyway', ['agent']])
  // This one has an agent of its own.
  work('inactive', 'working')
  const web = await worker.request('act', await wish('switch', 'main', ['web'], true))
  assert.deepEqual([web.question?.title, web.question?.ask], ['An agent is at work in web', null])
  assert.deepEqual(branches(), ['login', 'login'])
  work('permission', 'inactive')
  await worker.request('act', { workspaceId, ...one.question!.ask! })
  await ended()
  assert.deepEqual(branches(), ['main', 'login'])
  assert.deepEqual(host.callsOf('workspace.list').at(-1), {})
  assert.ok(host.callsOf('workspace.list').some((params) => (params as any).includeStatus))
})

test('notices an agent that starts while a repository waits for its turn', async () => {
  const { folder, branches } = newShared()
  const { work } = await openBoth(folder)
  git(`${folder}/web`, 'switch', '-qc', 'login')
  const lock = write(`${folder}/web`, '.git/index.lock', '')
  assert.equal((await worker.request('act', await wish('switch', 'main', ['web'], true))).question, null)
  work('inactive', 'working')
  remove(lock)
  const { tone, title, text } = await ended()
  assert.deepEqual([tone, title, text, branches()], ['warning', 'web stays as it is', "An agent started to work here in the meantime. Wait until it's done.", ['main', 'login']])
})

test('does nothing with a repository that is another one by now', async () => {
  const { folder, branches } = newShared()
  await open([folder])
  const old = await wish('switch', 'main', ['api'], true)
  git(`${folder}/api`, 'switch', '-qc', 'login')
  await worker.request('act', old)
  assert.deepEqual([[await ended()].map(({ tone, title, text }) => [tone, title, text])[0], branches()], [['warning', 'api stays as it is', 'It changed after the panel showed it. Look at it, and press once more.'], ['login', 'main']])
})

// ---- Repositories that are projects of their own in Orca, in one group -----------------------------

test('what somebody starts in one workspace of a group is what all of them show', async () => {
  const { folder, api, branches } = newShared()
  const [mine, other] = ['api', 'web'].map((name) => `${folder}/${name}`)
  orcaProjects.push(...orcaGroup([mine, other], { id: 'pulled' }))
  const asked: Asked[] = []
  await open([mine, other], { openAgent: async (about) => (asked.push(about), { isAsked: true, name: 'Claude' }) })
  const seenFrom = (id: string) => worker.request('look', { workspaceId: id })
  const [here, there] = [await seenFrom('identity:0'), await seenFrom('identity:1')]
  assert.deepEqual([here, there].map(({ view }) => [view!.project.name, view!.group?.mine, view!.repositories.rows.map(({ repo }) => repo)]), [['shop', 'api', ['api', 'web']], ['shop', 'web', ['api', 'web']]])

  api.pushTheirs('main', { 'new.js': 'x\n' })
  await worker.request('act', await wish('pull'))
  await ended()
  assert.deepEqual(worker.posts.filter(({ event }) => event === 'progress').map(({ payload }) => (payload as any).group).filter((id) => id !== 'group:pulled'), [])
  const { job } = await seenFrom('identity:1')
  assert.deepEqual([job?.fine, job?.summary?.state], [[{ repo: 'api', text: '1 new commit' }], 'none'])
  // The agent opens where somebody asks for it, and hears where the others are.
  await worker.request('summarize', { workspaceId: 'identity:1', at: job!.at })
  assert.equal(asked[0].folder, other)
  assert.match(asked[0].prompt, /^- api, in [^\n]+\/api"?: 1 commit on main/m)
  // The review of a change with several of them is in the workspace that's open.
  for (const path of [mine, other]) git(path, 'switch', '-qc', 'stores')
  commit(mine, { 'stores.js': 'x\n' }, 'Stores')
  write(other, 'stores.js', 'y\n')
  const [change] = (await seenFrom('identity:1')).view!.changes
  await worker.request('openReview', { workspaceId: 'identity:1', id: change.id, parts: [] })
  assert.deepEqual([change.repos, worker.host.callsOf('editor.open').at(-1)], [['api', 'web'], { workspaceId: 'identity:1', path: '.orca/monorepofy/Review.monorepofy' }])
  const { text } = { text: read(other, '.orca/monorepofy/Review.monorepofy') }
  assert.deepEqual((await worker.request('review.load', { text, view: 'all' }) as any).parts.map((part: any) => [part.repo, part.groups[0].files.map(({ path }: any) => path)]), [['api', ['stores.js']], ['web', ['stores.js']]])
  remove(`${other}/stores.js`)
  for (const path of [mine, other]) git(path, 'switch', '-q', 'main')
  await worker.request('forget', { workspaceId: 'identity:1' })
  assert.equal((await seenFrom('identity:0')).job, null)

  // An agent in one of them can be at work in the others from there.
  git(other, 'switch', '-qc', 'login')
  worker.host.respond('workspace.list', { workspaces: [mine, other].map((path, index) => ({ id: `identity:${index}`, kind: 'worktree', name: path, path, branch: null, hostId: 'local', status: { state: index ? 'inactive' : 'working', unread: false, terminalCount: 1, lastActivityAt: null } })), truncated: false, statusTruncated: false })
  const { question } = await worker.request('act', await wish('switch', 'main', ['web'], true))
  assert.match(question!.text, /^An agent is at work in api\. It can be at work on this one too/)
  assert.deepEqual(branches(), ['main', 'login'])
  await worker.request('act', { workspaceId, ...question!.ask! })
  await ended()
  assert.deepEqual(branches(), ['main', 'main'])
  assert.deepEqual(worker.refusals, [])
})

test('trying again is about the same folder and branch, also when another workspace shows what became of it', async () => {
  const { folder, web } = newShared()
  const [mine, other] = ['api', 'web'].map((name) => `${folder}/${name}`)
  orcaProjects.push(...orcaGroup([mine, other], { id: 'again' }))
  const [api, login] = [mine, other].map((repo) => newWorktree(repo, 'login'))
  git(login, 'push', '-q', '-u', 'origin', 'login')
  await open([api, login, other])
  // Somebody deletes the branch on the remote, so the pull can't work.
  git(login, 'remote', 'set-url', 'origin', `${folder}/gone`)
  await worker.request('act', await wish('pull', null, ['web']))
  await ended()
  const seenFrom = async (id: string) => {
    const { job, view } = await worker.request('look', { workspaceId: id })
    const row = view!.repositories.rows.find(({ repo }) => repo === 'web')!
    return [job!.title, job!.failed.map(({ folder, branch }) => folder === row.folder && branch === row.branch), row.branch]
  }
  assert.deepEqual(await seenFrom('identity:0'), ["Couldn't pull web in Workspace 1", [true], 'login'])
  assert.deepEqual(await seenFrom('identity:2'), ["Couldn't pull web in Workspace 1", [false], 'main'])
  assert.ok(web)
})

test('a button does nothing in a repository that is not in the group anymore', async () => {
  const { folder, web } = newShared()
  const [mine, other] = ['api', 'web'].map((name) => `${folder}/${name}`)
  const group = orcaGroup([mine, other], { id: 'left' })
  let answer: object[] | null = group
  await open([mine, other], { projects: () => answer })
  web.pushTheirs('main', { 'new.js': 'x\n' })
  const [before, pull] = [git(other, 'rev-parse', 'HEAD'), await wish('pull')]
  answer = []
  await worker.request('act', pull)
  await until(() => progress().at(-1)?.isRunning === false)
  assert.deepEqual([git(other, 'rev-parse', 'HEAD'), (await worker.request('look', {})).view!.repositories.rows], [before, []])
  // Without a word from Orca, nobody knows.
  answer = group
  assert.equal((await worker.request('look', { isRefresh: true })).view!.repositories.rows.length, 2)
  answer = null
  await assert.rejects(worker.request('act', await wish('pull')), /Orca doesn't say right now which repositories are in this group/)
  assert.equal(git(other, 'rev-parse', 'HEAD'), before)
})

test('nobody marks a file as viewed that is not the one they looked at', async () => {
  const [folder, elsewhere] = [manyRepos('api', 'web'), newRepo(`${newFolder()}/web`)]
  const [api, web] = ['api', 'web'].map((name) => `${folder}/${name}`)
  for (const repo of [api, web, elsewhere]) {
    git(repo, 'switch', '-qc', 'login')
    commit(repo, { 'login.js': `${repo}\n` }, 'Add the login')
  }
  let answer = orcaGroup([api, web], { id: 'marked' })
  await open([api], { projects: () => answer })
  const { view } = await worker.request('look', {})
  await worker.request('openReview', { id: view!.changes[0].id, parts: [], path: null })
  const text = read(api, '.orca/monorepofy/Review.monorepofy')
  const load = async () => (await worker.request('review.load', { text, view: 'all' }) as any).parts.map(({ id, source, groups: [{ files: [{ path, mark, seen }] }] }: any) => ({ asked: { text, view: 'all', part: id, source, group: 'all', path }, mark, seen }))
  const [, shown] = await load()
  // It can change right before somebody presses.
  commit(web, { 'login.js': 'y\n' }, 'Change it')
  const [, changed] = await load()
  await assert.rejects(worker.request('review.mark', { ...shown.asked, mark: shown.mark, isViewed: true }), /changed since you looked at it/)
  await worker.request('review.mark', { ...changed.asked, mark: changed.mark, isViewed: true })
  assert.deepEqual((await load()).map(({ seen }: any) => seen), ['new', 'viewed'])

  // And another repository can have the same name, branch and file.
  answer = orcaGroup([api, elsewhere], { id: 'marked', others: [web] })
  await worker.request('group', { workspaceId, id: 'group:marked', mark: (await worker.request('look', { isRefresh: true })).view!.group!.mark, isTogether: true })
  await worker.request('look', { isRefresh: true })
  const [, other] = await load()
  assert.deepEqual([other.asked.part, other.asked.source === shown.asked.source, other.seen], [shown.asked.part, false, 'new'])
  for (const [request, more] of [['review.patch', { isWhole: false }], ['review.open', {}], ['review.mark', { isViewed: true }]] as const) await assert.rejects(worker.request(request, { ...changed.asked, ...more } as any), /isn't part of the change/)
  assert.deepEqual((await load()).map(({ seen }: any) => seen), ['new', 'new'])
})

test('no agent sums up what came into a repository that is not in the group anymore', async () => {
  const { folder, web } = newShared()
  const [api, other] = ['api', 'web'].map((name) => `${folder}/${name}`)
  const docs = newRepo(`${folder}/docs`)
  let answer = orcaGroup([api, other], { id: 'summed' })
  const asked: Asked[] = []
  await open([api, docs], { projects: () => answer, openAgent: async (about) => (asked.push(about), { isAsked: true, name: 'Claude' }) })
  web.pushTheirs('main', { 'new.js': 'x\n' })
  await worker.request('act', await wish('pull'))
  const { at, summary } = await ended()
  assert.equal(summary?.state, 'none')
  answer = orcaGroup([api, docs], { id: 'summed', others: [other] })
  await worker.request('group', { workspaceId, id: 'group:summed', mark: (await worker.request('look', { isRefresh: true })).view!.group!.mark, isTogether: true })
  // The one that's new in the group doesn't get it either.
  for (const id of ['identity:0', 'identity:1']) {
    await assert.rejects(worker.request('summarize', { workspaceId: id, at }), /Nobody knows this pull anymore/)
    assert.equal((await worker.request('look', { workspaceId: id })).job?.summary ?? null, null)
  }
  assert.deepEqual(asked, [])
})

test('a button is only about the repository that the panel showed, also when another one has its name now', async () => {
  const { folder } = newShared()
  const [api, web] = ['api', 'web'].map((name) => `${folder}/${name}`)
  const others = newRepo(`${folder}/docs/web`)
  const theirs = newRemote(others)
  theirs.pushTheirs('main', { 'new.js': 'x\n' })
  let answer = orcaGroup([api, web], { id: 'replaced' })
  await open([api], { projects: () => answer })
  const fetch = await wish('fetch')
  answer = orcaGroup([api, others], { id: 'replaced' })
  const before = git(others, 'rev-parse', 'origin/main')
  await worker.request('act', fetch)
  await until(() => progress().at(-1)?.isRunning === false)
  const { rows } = (await worker.request('look', {})).view!.repositories
  assert.deepEqual([git(others, 'rev-parse', 'origin/main'), rows.map(({ folder }) => git(folder, 'rev-parse', '--show-toplevel'))], [before, [api, others].map((path) => git(path, 'rev-parse', '--show-toplevel'))])
})

test('an agent that starts in another repository of the group stops a switch that waits for its turn', async () => {
  const { folder, branches } = newShared()
  const paths = ['api', 'web'].map((name) => `${folder}/${name}`)
  orcaProjects.push(...orcaGroup(paths, { id: 'waiting' }))
  await open(paths)
  const work = (...states: string[]) => worker.host.respond('workspace.list', { workspaces: paths.map((path, index) => ({ id: `identity:${index}`, kind: 'worktree', name: path, path, branch: null, hostId: 'local', status: { state: states[index], unread: false, terminalCount: 1, lastActivityAt: null } })), truncated: false, statusTruncated: false })
  work('inactive', 'inactive')
  git(paths[1], 'switch', '-qc', 'login')
  const { question } = await worker.request('act', await wish('switch', 'main', ['web']))
  const lock = write(paths[1], '.git/index.lock', '')
  assert.equal((await worker.request('act', { workspaceId, ...question!.ask! })).question, null)
  work('working', 'inactive')
  remove(lock)
  const { title, text } = await ended()
  assert.deepEqual([title, branches()], ['web stays as it is', ['main', 'login']])
  assert.match(text, /^An agent started to work in api in the meantime, and it can be at work on this one too/)
})

test('somebody can say that a group belongs together, and take it back', async () => {
  const folder = manyRepos('api', 'web', 'clock')
  const [group] = orcaGroup([`${folder}/api`, `${folder}/web`], { id: 'asked', others: [`${folder}/clock`] })
  orcaProjects.push(group)
  await open([`${folder}/api`, `${folder}/web`])
  const look = async (id = workspaceId) => (await worker.request('look', { workspaceId: id })).view!
  const about = ({ project, group }: Awaited<ReturnType<typeof look>>) => [project.repos, group?.isTogether, group?.isAsked]
  assert.deepEqual(about(await look()), [0, false, true])
  const say = async (isTogether: boolean, id = group.id) => worker.request('group', { workspaceId, id, mark: (await look()).group!.mark, isTogether })
  await assert.rejects(say(true, 'group:other'), /Other repositories are in this group now/)
  // Somebody changes the group after the panel showed it.
  const { mark } = (await look()).group!
  const others = orcaGroup(['api', 'clock'].map((name) => `${folder}/${name}`), { id: 'asked', others: [`${folder}/web`] })
  orcaProjects.splice(orcaProjects.indexOf(group), 1, ...others)
  await assert.rejects(worker.request('group', { workspaceId, id: group.id, mark, isTogether: true }), /Other repositories are in this group now/)
  assert.deepEqual(about(await look()), [0, false, true])
  orcaProjects.splice(orcaProjects.indexOf(others[0]), 1, group)
  await worker.request('look', { workspaceId, isRefresh: true })
  await say(true)
  assert.deepEqual([about(await look()), about(await look('identity:1'))], [[2, true, false], [2, true, false]])
  await say(false)
  assert.deepEqual([about(await look()), about(await look('identity:1'))], [[0, false, false], [0, false, false]])
  // Without another project in there, nobody has to ask.
  orcaProjects.splice(orcaProjects.indexOf(group), 1, ...orcaGroup(['api', 'web', 'clock'].map((name) => `${folder}/${name}`), { id: 'moved' }))
  assert.deepEqual(about((await worker.request('look', { workspaceId, isRefresh: true })).view!), [3, true, false])
})
