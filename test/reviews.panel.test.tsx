// The panel's tab with what waits for a review. Run with `orca plugin test .`: these need the panel runtime that Orca ships.
import { afterEach, assert, mockHost, mount, test, type TestPanel } from 'orca/testing'
import * as panelModule from '../src/panel'
import type { Agent, Efforts, Request, Reviews, Waiting } from '../src/protocol'

const here = { id: 'identity:shop', name: 'shop', isOnThisComputer: true }
const waiting = (repo: string, number: number, more: Partial<Waiting> = {}): Waiting => ({ key: `example/${repo}#${number}`, repo, number, url: `https://github.com/example/${repo}/pull/${number}`, title: 'Order again', step: null, size: '2 files, +5 −1', isReadable: true, notes: [], ...more })
const none = { state: 'none' as const, doing: '', agent: '', at: null, news: '', problem: '' }
const request = (more: Partial<Request> = {}): Request => ({
  id: 'one', title: 'Order again', who: 'ana asks for your review', at: 1, reason: 'ana linked these as one change.', also: '', place: { id: 'here', name: 'shop', isHere: true, isGroup: false }, pulls: [waiting('api', 1, { step: 1 }), waiting('web', 2, { step: 2 })], review: none, ...more
})
const reviewsOf = (changes: Request[], more: Partial<Reviews> = {}): Reviews => ({ login: 'marta', at: 1, problem: null, isKnown: true, count: changes.length, more: 0, changes, ...more })
const [claude, codex] = [{ id: 'claude', name: 'Claude', isDefault: true }, { id: 'codex', name: 'Codex', isDefault: false }]
const levels: Efforts = { model: { id: 'big', name: 'Big' }, efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }] }

let panel: TestPanel
afterEach(() => panel?.unmount())

type World = { reviews: Reviews; isForReviews?: boolean; agents?: Agent[]; onAgents?: () => void; efforts?: Efforts; onStart?: () => Promise<Reviews> }

/** `world` is what the worker answers. Tests change it. */
async function open(world: World, { persisted = {}, context = true }: { persisted?: Record<string, unknown>; context?: boolean } = {}) {
  const host = mockHost({
    requests: {
      look: () => ({ workspace: here, view: null, job: null, againInMs: 30_000, reviews: world.reviews, isForReviews: world.isForReviews ?? false }),
      agents: () => {
        world.onAgents?.()
        return world.agents ?? [claude, codex]
      },
      efforts: () => world.efforts ?? levels,
      startReview: () => world.onStart?.() ?? world.reviews
    }
  })
  panel = await mount(panelModule, { host, persisted: { workspace: { tab: 'reviews' }, plugin: persisted } })
  await panel.emit('workspace.changed', { context: context ? { workspaceId: here.id, displayName: here.name, branch: 'main', terminals: [] } : null })
}
const asked = (name: string) => (panel.host.callsOf('plugin.request') as { name: string; input: Record<string, unknown> }[]).filter((call) => call.name === name).map(({ input }) => input)
const sees = (text: string | RegExp) => panel.find({ text }) !== null || panel.find({ label: text }) !== null
const button = (text: string) => panel.find({ role: 'button', text })
const isClean = () => assert.deepEqual([panel.errors, panel.warnings, panel.refusals], [[], [], []])

test('one press starts the review of a whole change with the default agent', async () => {
  await open({ reviews: reviewsOf([request()]) })
  assert.ok(sees('Reviews (1)') && sees('marta on GitHub') && sees('ana asks for your review') && sees('Claude reviews, with its usual effort'))
  assert.deepEqual(asked('startReview'), [], 'nothing starts by itself')
  await panel.press(button('Review with Claude')!)
  assert.deepEqual(asked('startReview'), [{ workspaceId: here.id, keys: ['example/api#1', 'example/web#2'], shown: ['example/api#1', 'example/web#2'], place: 'here', agent: 'claude', effort: null }])
  isClean()
})

test('says where the agent opens when every repository has a folder of its own', async () => {
  await open({ reviews: reviewsOf([request({ place: { id: 'web', name: 'web', isHere: false, isGroup: true } })]) })
  assert.ok(sees('The agent opens in web, and reads the others in their own folders.'))
  isClean()
})

test('remembers the agent and the effort that somebody chose', async () => {
  await open({ reviews: reviewsOf([request()]) })
  assert.deepEqual(asked('efforts'), [], 'asking an agent takes a while, so only when somebody wants to know')
  await panel.press(button('Change')!)
  await panel.select({ label: 'Agent' }, 'codex')
  assert.ok(sees(/^With Big, the model that Codex is set to/))
  await panel.select({ label: 'Effort' }, 'high')
  await panel.press(button('Done')!)
  assert.ok(sees('Codex reviews, with the effort “High”'))
  assert.deepEqual(panel.persisted.plugin.reviewer, { agent: 'codex', effort: { id: 'high', name: 'High' } })
  await panel.press(button('Review with Codex')!)
  assert.deepEqual(asked('startReview').map(({ agent, effort }) => [agent, effort]), [['codex', 'high']])
  // The levels of one agent can mean nothing to another.
  await panel.press(button('Change')!)
  await panel.select({ label: 'Agent' }, 'claude')
  assert.deepEqual(panel.persisted.plugin.reviewer, { agent: 'claude', effort: null })
  isClean()
})

test('never takes another agent than the chosen one', async () => {
  await open({ reviews: reviewsOf([request()]) }, { persisted: { reviewer: { agent: 'gemini', effort: null } } })
  assert.ok(sees("The agent that you chose isn't there anymore") && !button('Review with Claude'))
  await panel.press(button('Choose an agent')!)
  await panel.select({ label: 'Agent' }, 'codex')
  assert.ok(button('Review with Codex'))
  isClean()
})

test('says why there are no agents, and asks again', async () => {
  const world: World = { reviews: reviewsOf([request()]), onAgents: () => { throw new Error("Orca can't find an agent on this computer.") } }
  await open(world)
  assert.ok(sees("Orca can't find an agent on this computer.") && !button('Review with Claude'))
  world.onAgents = undefined
  await panel.press(button('Try again')!)
  await panel.press(button('Done')!)
  assert.ok(button('Review with Claude'))
  isClean()
})

test('leaves out what somebody does not want, and what no agent can read', async () => {
  const world: World = { reviews: reviewsOf([request({ pulls: [waiting('api', 1), waiting('web', 2, { title: 'A button for it' }), waiting('docs', 3, { isReadable: false })] })]) }
  await open(world)
  assert.ok(sees('A button for it') && sees('2 of 3 pull requests') && !panel.find({ type: 'Checkbox', label: 'docs' }))
  await panel.toggle({ label: 'web' })
  assert.ok(sees('1 of 3 pull requests'))
  await panel.press(button('Review with Claude')!)
  assert.deepEqual([asked('startReview')[0].keys, asked('startReview')[0].shown], [['example/api#1'], ['example/api#1', 'example/web#2', 'example/docs#3']])
  await panel.toggle({ label: 'api' })
  assert.equal(button('Review with Claude')!.props.disabled, true)
  // The rest is reviewed and gone. This one has no checkbox anymore, so it can't stay out.
  world.reviews = reviewsOf([request({ pulls: [waiting('web', 2)] })])
  await panel.post('changed', null)
  await panel.press(button('Review with Claude')!)
  assert.deepEqual(asked('startReview')[1].keys, ['example/web#2'])
  isClean()
})

test('says what a review is doing, what went wrong, and what is new after it', async () => {
  const showing = (review: Partial<Request['review']>) => reviewsOf([request({ review: { ...none, ...review } })])
  const world: World = { reviews: showing({}) }
  let answer = (_: Reviews) => {}
  world.onStart = () => new Promise((resolve) => (answer = resolve))
  await open(world)
  // The press is only over once there's an answer.
  const pressing = panel.press(button('Review with Claude')!)
  for (let i = 0; i < 100 && !button('Getting the newest commits'); i++) await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(button('Getting the newest commits')?.props.disabled, true)
  answer((world.reviews = showing({ state: 'starting', doing: 'Opening the agent' })))
  await pressing
  assert.equal(button('Opening the agent')?.props.disabled, true)
  world.reviews = showing({ problem: 'api #1: Are you online? Nothing was started.' })
  await panel.post('changed', null)
  assert.ok(sees('api #1: Are you online? Nothing was started.') && button('Review with Claude'))
  world.reviews = showing({ state: 'open', agent: 'Claude', at: 1, news: 'api changed since then.' })
  await panel.post('changed', null)
  assert.ok(sees(/^Claude started a review .*api changed since then\.$/) && button('Review again with Claude'))
  world.onStart = async () => { throw new Error('Orca started the plugin again.') }
  await panel.press(button('Review again with Claude')!)
  assert.ok(sees('Orca started the plugin again.') && button('Review again with Claude'))
  isClean()
})

test('never shows an unknown answer as nothing to do', async () => {
  const world: World = { reviews: reviewsOf([], { login: null, at: null, isKnown: false, problem: 'Run gh auth login in a terminal.' }) }
  await open(world)
  assert.ok(sees('Nobody knows what waits for you') && sees('Run gh auth login in a terminal.') && !sees('Nothing waits for you'))
  world.reviews = reviewsOf([request()], { problem: "GitHub didn't answer." })
  await panel.post('changed', null)
  assert.ok(sees('This can be out of date') && button('Review with Claude'))
  world.reviews = reviewsOf([])
  await panel.post('changed', null)
  assert.ok(sees('Nothing waits for you') && sees('Reviews'))
  isClean()
})

test('shows what waits in every workspace, and without any', async () => {
  const away = request({ id: 'far', title: 'Fix the clock', place: null, pulls: [waiting('clock', 3, { isReadable: false })] })
  await open({ reviews: reviewsOf([request({ place: { id: 'shop', name: 'Shop', isHere: false, isGroup: false } }), away]) }, { context: false })
  assert.ok(sees('The agent opens in Shop, where these repositories are.') && sees('Not in Orca') && sees('Fix the clock'))
  assert.equal(panel.findAll({ role: 'button', text: 'Review with Claude' }).length, 1)
  await panel.press(button('Review with Claude')!)
  assert.equal('workspaceId' in asked('startReview')[0], false)
  isClean()
})

test('goes to this tab when somebody pressed the number in the status bar', async () => {
  const world: World = { reviews: reviewsOf([request()]) }
  await open(world)
  await panel.select({ label: 'Monorepofy' }, 'changes')
  assert.ok(!sees('Waiting for your review'))
  world.isForReviews = true
  await panel.post('changed', null)
  assert.ok(sees('Waiting for your review'))
  isClean()
})
