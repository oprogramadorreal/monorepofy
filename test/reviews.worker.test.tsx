// What the worker does about reviews. Run with `orca plugin test .`: these need the worker host that Orca ships.
import { afterEach, assert, mockHost, mountWorker, test, type TestWorker } from 'orca/testing'
import type { Request, Reviews } from '../src/protocol'
import { deactivate, workerWith } from '../src/worker.mjs'
import { commit, git, gitHub, home, isThere, manyRepos, newFolder, newRemote, orcaProject, orcaProjects, read, remove } from './helpers.mjs'

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

let worker: TestWorker
afterEach(() => {
  worker?.deactivate()
  remove(`${home}/.monorepofy/reviews.json`)
})

type Asked = { folder: string; prompt: string; agent: string; effort: string | null }
type Pull = ReturnType<typeof newPull>

/** A pull request from somebody else that this computer doesn't have yet. */
function newPull(folder: string, repo: string, number: number) {
  const { theirs, remote } = newRemote(`${folder}/${repo}`)
  // Git goes to the folder on this disk, and everybody else sees the address on GitHub.
  git(`${folder}/${repo}`, 'remote', 'set-url', 'origin', `https://github.com/example/${repo}.git`)
  git(`${folder}/${repo}`, 'config', `url.${remote}.insteadOf`, `https://github.com/example/${repo}.git`)
  const from = git(theirs, 'rev-parse', 'main')
  git(theirs, 'switch', '-qc', 'stores')
  const push = (text: string) => {
    const head = commit(theirs, { 'stores.js': text })
    git(theirs, 'push', '-qf', 'origin', `HEAD:refs/pull/${number}/head`)
    return head
  }
  const pull = {
    repo: `example/${repo}`, number, url: `https://github.com/example/${repo}/pull/${number}`, title: `Stores in ${repo}`, state: 'open', branch: 'stores', head: push('one\n'), into: 'main', baseHead: from,
    checks: { state: 'none', failed: [] }, hasConflicts: false, added: 1, removed: 0, files: 1, createdAt: number, from: `ana/${repo}`, author: 'ana', body: '', kind: 'asked', isReviewed: false, ask: { id: `ask-${number}`, ids: [`ask-${number}`], at: number, by: 'ana', isOwn: false }
  }
  return { pull, from, remote, push: (text: string) => (pull.head = push(text)) }
}

async function open(folders: string[], waiting: Pull[], { openAgent, onAsk }: { openAgent?: (asked: Asked) => Promise<{ isAsked: boolean; name: string }>; onAsk?: () => unknown } = {}) {
  const started: Asked[] = []
  const github = { problem: null as string | null, asked: 0, login: 'marta' }
  const cli = {
    panelsOpened: 0, openPanel: async () => cli.panelsOpened++ < 9, projectsInOrca: async () => orcaProjects,
    openAgent: async (asked: Asked) => (started.push(asked), openAgent ? openAgent(asked) : { isAsked: true, name: 'Codex' }),
    agentsInOrca: async () => [{ id: 'codex', name: 'Codex', isDefault: true }], effortsOf: async () => ({ model: null, efforts: [] })
  }
  const askRequests = async () => {
    github.asked++
    onAsk?.()
    return github.problem ? { login: null, pulls: null, more: 0, problem: github.problem } : { login: github.login, pulls: waiting.map(({ pull }) => structuredClone(pull)), more: 0, problem: null }
  }
  const workspaces = folders.map((path, index) => ({ id: `identity:${index}`, kind: 'folder', name: `Workspace ${index}`, path, branch: 'main', hostId: 'local' }))
  const host = mockHost({
    results: { 'workspace.list': { workspaces, truncated: false }, 'workspace.readContext': { workspaceId: 'identity:0', branch: 'main', displayName: 'Workspace 0', terminals: [] }, 'statusBar.update': { ok: true }, 'notifications.show': { shown: true } }
  })
  worker = await mountWorker({ default: workerWith(cli, { ask: gitHub({}), runs: async () => [], askRequests }), deactivate }, { host })
  await until(async () => github.asked > 0 && host.callsOf('statusBar.update').length > 0)
  return { cli, host, started, github }
}

const reviews = async (): Promise<Reviews> => (await worker.request('look', { workspaceId: 'identity:0' })).reviews
async function until(isTrue: () => Promise<boolean> | boolean) {
  for (let i = 0; i < 300 && !(await isTrue()); i++) await sleep(25)
  assert.ok(await isTrue(), 'it never happened')
}
/** Presses the button, and waits for what becomes of it. */
async function start(request: Request, more: Partial<{ keys: string[]; agent: string; effort: string | null }> = {}) {
  const answer = await worker.request('startReview', { workspaceId: 'identity:0', keys: request.pulls.map(({ key }) => key), shown: request.pulls.map(({ key }) => key), place: request.place!.id, agent: 'codex', effort: 'high', ...more })
  let now = answer.changes[0]
  assert.equal(now.review.state, 'starting')
  await until(async () => (now = (await reviews()).changes[0]).review.state !== 'starting')
  return now.review
}

/** A change in two repositories of a project, while another workspace is in front. */
function newChange() {
  const [folder, other] = [manyRepos('api', 'web'), newFolder('other')]
  orcaProject(folder)
  return { folder, other, api: newPull(folder, 'api', 1), web: newPull(folder, 'web', 2) }
}

test('one press has the chosen agent review a change in every repository, wherever somebody is', async () => {
  const { folder, other, api, web } = newChange()
  const { started, host } = await open([other, folder], [api, web])
  const { changes: [request], count, login } = await reviews()
  assert.deepEqual([login, count, request.place?.name, request.place?.isHere, request.pulls.map(({ repo, isReadable }) => [repo, isReadable])], ['marta', 1, 'Workspace 1', false, [['api', true], ['web', true]]])
  assert.deepEqual(host.callsOf('statusBar.update').at(-1), { id: 'reviews', visible: true, text: '1 to review', tone: 'accent', tooltip: 'One change waits for your review' })
  const { at, ...review } = await start(request)
  assert.deepEqual([typeof at, review], ['number', { state: 'open', doing: '', agent: 'Codex', news: '', problem: '' }])
  const [{ prompt, ...how }] = started
  assert.deepEqual([started.length, how], [1, { folder, agent: 'codex', effort: 'high' }])
  for (const { pull, from } of [api, web]) assert.ok(prompt.includes(`${from}..${pull.head}`))
  assert.equal(git(`${folder}/web`, 'show', `${web.pull.head}:stores.js`), 'one')
  assert.equal(git(`${folder}/web`, 'branch', '-a', '--list', '*stores*'), '')
  assert.deepEqual(worker.refusals, [])
})

test('reviews what was pushed last, and says afterwards when there is more', async () => {
  const { folder, api, web } = newChange()
  const { started } = await open([folder], [api, web])
  const { changes: [request] } = await reviews()
  const old = api.pull.head
  // Between the look and the press.
  api.push('two\n')
  assert.equal((await start(request)).state, 'open')
  assert.ok(started[0].prompt.includes(api.pull.head) && !started[0].prompt.includes(old))
  web.push('three\n')
  await worker.request('look', { workspaceId: 'identity:0', isRefresh: true })
  await until(async () => (await reviews()).changes[0].review.news === 'web changed since then.')
})

test('starts nothing when something is missing, and says what', async () => {
  const { folder, api, web } = newChange()
  const { started, github } = await open([folder], [api, web])
  const { changes: [request] } = await reviews()
  remove(web.remote)
  web.pull.head = 'a'.repeat(40)
  assert.match((await start(request)).problem, /^web #2: .+ Nothing was started\.$/)
  // Without that one, it works.
  assert.deepEqual([(await start(request, { keys: ['example/api#1'] })).state, started.length], ['open', 1])
  assert.ok(!started[0].prompt.includes('example/web'))
  github.problem = "GitHub didn't answer."
  assert.match((await start(request)).problem, /^GitHub didn't answer\. So nobody knows/)
  github.problem = null
  assert.match((await start(request, { keys: ['example/api#1', 'example/docs#9'] })).problem, /doesn't wait for your review anymore/)
  assert.equal(started.length, 1)
})

test('two presses are one review, and a failed one can start again', async () => {
  const { folder, api, web } = newChange()
  const answers = [async () => { throw new Error("Orca couldn't open Codex.") }, async () => (await sleep(300), { isAsked: false, name: 'Codex' })]
  const { started } = await open([folder], [api, web], { openAgent: () => answers.shift()!() })
  const { changes: [request] } = await reviews()
  assert.deepEqual([(await start(request)).problem, (await reviews()).changes[0].review.state], ["Orca couldn't open Codex.", 'none'])
  const [first] = await Promise.all([start(request), start(request)])
  assert.deepEqual([first.state, first.problem, started.length], ['open', "Codex is open, but Orca can't say whether it knows what to do. Look at its tab.", 2])
})

test('one more pull request in the change does not make room for a second review of the rest', async () => {
  const { folder, api, web } = newChange()
  let finish = () => {}
  const waiting = [web]
  const { started } = await open([folder], waiting, { openAgent: () => new Promise((resolve) => (finish = () => resolve({ isAsked: true, name: 'Codex' }))) })
  const { changes: [before] } = await reviews()
  const reviewing = start(before)
  await until(() => started.length === 1)
  // It's older, so the change has another ID now.
  waiting.push(api)
  await worker.request('look', { workspaceId: 'identity:0', isRefresh: true })
  await until(async () => (await reviews()).changes[0].pulls.length === 2)
  const { changes: [now] } = await reviews()
  assert.deepEqual([now.id === before.id, now.review.state, now.review.doing], [false, 'starting', 'Opening the agent'])
  await worker.request('startReview', { workspaceId: 'identity:0', keys: now.pulls.map(({ key }) => key), shown: now.pulls.map(({ key }) => key), place: now.place!.id, agent: 'codex', effort: null })
  finish()
  assert.deepEqual([(await reviewing).news, started.length], ["api wasn't part of it.", 1])
})

test('what nobody saw yet stays news, and what the card showed is none before GitHub is asked again', async () => {
  const { folder, api, web } = newChange()
  const waiting = [web]
  const told = () => { try { return JSON.parse(read(home, '.monorepofy/reviews.json')).accounts.marta.told.map(([id]: [string]) => id) } catch { return [] } }
  let whenAsked: string[] = []
  const { github } = await open([folder], waiting, { onAsk: () => (whenAsked = told()) })
  const { changes: [before] } = await reviews()
  // It comes after the last look, so the card doesn't have it.
  waiting.push(api)
  assert.equal((await start(before)).news, "api wasn't part of it.")
  assert.deepEqual([whenAsked, told()], [['ask-2'], ['ask-2']])
  // Nothing starts this time, but whoever leaves one out knows about it, also after Orca started the plugin again.
  const { changes: [now] } = await reviews()
  github.problem = "GitHub didn't answer."
  await start(now, { keys: ['example/web#2'] })
  assert.deepEqual(told().sort(), ['ask-1', 'ask-2'])
})

test('a review that did not start does not hide another one that is still starting', async () => {
  const { folder, api, web } = newChange()
  web.pull.branch = 'something-else'
  let finish = () => {}
  const { started } = await open([folder], [api, web], { openAgent: () => new Promise((resolve) => (finish = () => resolve({ isAsked: true, name: 'Codex' }))) })
  const of = async (key: string) => (await reviews()).changes.find(({ pulls }) => pulls.some((pull) => pull.key === key))!
  const press = ({ pulls, place }: Request) => worker.request('startReview', { workspaceId: 'identity:0', keys: pulls.map(({ key }) => key), shown: pulls.map(({ key }) => key), place: place!.id, agent: 'codex', effort: null })
  assert.equal((await reviews()).changes.length, 2)
  await press(await of('example/api#1'))
  await until(() => started.length === 1)
  // They turn out to be one change while the other one tries to start, and it can't.
  const second = await of('example/web#2')
  web.pull.branch = 'stores'
  web.pull.head = 'a'.repeat(40)
  await press(second)
  await until(async () => (await reviews()).changes.length === 1)
  // Nobody sees yet that it didn't start, so this only gives it the time for that.
  await sleep(2_000)
  const { changes: [both] } = await reviews()
  assert.deepEqual([both.pulls.length, both.review.state, both.review.problem], [2, 'starting', ''])
  await press(both)
  finish()
  await until(async () => (await reviews()).changes[0].review.state === 'open')
  const { news, problem } = (await reviews()).changes[0].review
  assert.deepEqual([started.length, news], [1, "web wasn't part of it."])
  assert.match(problem, /^web #2: .+ Nothing was started\.$/)
})

test('the agent opens where the card says, also for a part of the change', async () => {
  const { folder, api, web } = newChange()
  // This one is in front, and has just as much of what's left.
  const front = `${newFolder()}/api`
  git(folder, 'clone', '-q', `${folder}/api`, front)
  git(front, 'remote', 'set-url', 'origin', 'https://github.com/example/api.git')
  const { started } = await open([front, folder], [api, web])
  const { changes: [request] } = await reviews()
  assert.equal(request.place?.name, 'Workspace 1')
  await start(request, { keys: ['example/api#1'] })
  assert.equal(started[0].folder, folder)
})

test('a review belongs to the account that it started with', async () => {
  const { folder, api, web } = newChange()
  let finish = () => {}
  const { started, github } = await open([folder], [api, web], { openAgent: () => new Promise((resolve) => (finish = () => resolve({ isAsked: true, name: 'Codex' }))) })
  const reviewing = start((await reviews()).changes[0])
  await until(() => started.length === 1)
  github.login = 'other'
  await worker.request('look', { workspaceId: 'identity:0', isRefresh: true })
  await until(async () => (await reviews()).login === 'other')
  finish()
  assert.equal((await reviewing).state, 'none')
  const { accounts } = JSON.parse(read(home, '.monorepofy/reviews.json'))
  assert.deepEqual([accounts.marta.started.length, accounts.other?.started ?? []], [2, []])
})

test('the number in the status bar opens the tab once, and is gone without anything to review', async () => {
  const { cli, host } = await open([manyRepos('api')], [])
  assert.deepEqual([host.callsOf('statusBar.update').at(-1), (await reviews()).count], [{ id: 'reviews', visible: false }, 0])
  await worker.command('reviews')
  assert.deepEqual([cli.panelsOpened, (await worker.request('look', {})).isForReviews, (await worker.request('look', {})).isForReviews], [1, true, false])
  assert.equal(isThere(`${home}/.monorepofy/reviews.json`), false)
})
