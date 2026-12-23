// Run with `orca plugin test .`: these need the panel runtime that Orca ships.
import { afterEach, assert, mockHost, mount, test, type TestPanel } from 'orca/testing'
import * as panelModule from '../src/panel'
import type { Card, Detail, Part, View } from '../src/protocol'

const here = { id: 'identity:shop', name: 'shop', isOnThisComputer: true }
const elsewhere = { id: 'identity:other', name: 'other', isOnThisComputer: true }
const size = { files: 2, added: 5, removed: 1, viewed: 0, changedAgain: 0 }

const card = (id: string, more: Partial<Card> = {}): Card => ({
  id, title: `Change ${id}`, branch: 'stores', authors: ['Claude'], repos: ['api', 'web'], way: 'api → web', hasOrder: true, size, pulls: { all: 0, merged: 0 },
  next: { tone: 'warning', title: "Commit what's left in web", text: "1 file isn't in a commit yet.", inSourceControl: true, links: [] }, approval: null, place: { root: '/tasks/stores', name: 'stores' }, elsewhere: null, isHere: true, isFinished: false, changedAt: 1, ...more
})
const part = (repo: string, more: Partial<Part> = {}): Part => ({
  id: `${repo}\nstores\ntask:1`, repo, about: null, step: 1, purpose: `What ${repo} adds`, branch: 'stores', where: '', size, commits: 1, pull: null, notes: [{ tone: 'warning', text: `Something about ${repo}` }],
  files: [{ path: 'src/a.ts', status: 'A', added: 4, removed: 0, seen: 'new', isLoose: false }, { path: 'README.md', status: 'M', added: 1, removed: 1, seen: 'viewed', isLoose: true }], moreFiles: 0, ...more
})
const detail = (id: string, more: Partial<Detail> = {}): Detail => ({ ...card(id), why: 'Because people say store.', reason: 'Claude described them as one change.', untouched: ['docs'], parts: [part('api'), part('web', { step: 2 })], ...more })
const view = (more: Partial<View> = {}): View => ({
  project: { name: 'Shop', repos: 3, isTask: false, isMultiRepo: true }, changes: [card('one'), card('two', { isHere: false })], finished: [], loose: [], waiting: [], quiet: ['docs'], older: [], leftOut: [], problems: [],
  github: { at: 1, problem: null, missing: [], isUsed: true }, detail: null, at: 1, ...more
})

let panel: TestPanel
afterEach(() => panel?.unmount())

type World = { view?: Partial<View>; details?: Record<string, Detail>; trouble?: string; refuse?: string; onLook?: () => Promise<void> }

/** `world` is what the worker answers. Tests change it. */
async function open(world: World = {}) {
  const act = () => {
    if (world.refuse) throw new Error(world.refuse)
    return null
  }
  const host = mockHost({
    requests: {
      look: async ({ workspaceId, open: wanted }) => {
        await world.onLook?.()
        if (world.trouble) throw new Error(world.trouble)
        const other = view({ project: { name: 'Other', repos: 2, isTask: false, isMultiRepo: false }, changes: [] })
        if (workspaceId === elsewhere.id) return { workspace: elsewhere, view: other, againInMs: 30_000 }
        const details = Object.values(world.details ?? {})
        const found = wanted && (details.find(({ id }) => id === wanted.id) ?? details.find(({ parts }) => parts.some(({ id }) => wanted.parts.includes(id))))
        return { workspace: here, view: view({ ...world.view, detail: found ?? null }), againInMs: 30_000 }
      },
      openReview: act, openWorkspace: act, openSourceControl: act
    }
  })
  panel = await mount(panelModule, { host })
  await goTo(here)
}
const goTo = ({ id, name }: typeof here) => panel.emit('workspace.changed', { context: { workspaceId: id, displayName: name, branch: 'main', terminals: [] } })
const asked = (name: string) => (panel.host.callsOf('plugin.request') as { name: string; input: Record<string, unknown> }[]).filter((call) => call.name === name).map(({ input }) => input)
/** The title of a list item or an empty state is its label. */
const sees = (text: string | RegExp) => panel.find({ text }) !== null || panel.find({ label: text }) !== null
/** A change in the list is a button too, and says more than its title. */
const press = (name: string) => panel.press(panel.find({ role: 'button', text: name }) ?? panel.find({ role: 'button', text: new RegExp(`^${name} `) }) ?? { label: name })
const isClean = () => assert.deepEqual([panel.errors, panel.warnings, panel.refusals], [[], [], []])

test('goes from the list into one change and back', async () => {
  await open({ details: { two: detail('two') } })
  assert.ok(sees('In this workspace') && sees('Other changes') && sees('1 repository without changes') && sees('api → web'))
  await press('Change two')
  assert.ok(sees('Because people say store.') && sees('What api adds') && sees('Repositories, in merge order') && sees(/^Nothing changed in docs/))
  // After Orca starts again, the same change is still open.
  assert.deepEqual(panel.persisted.workspace.open, { id: 'two', parts: ['api\nstores\ntask:1', 'web\nstores\ntask:1'] })
  await press('← All changes')
  assert.ok(sees('Other changes') && !sees('What api adds'))
  isClean()
})

test('opens the review at the start, or at one file', async () => {
  await open({ details: { one: detail('one') } })
  await press('Change one')
  await press('Review all changes')
  assert.equal(panel.find({ type: 'Tree' }), null, 'files only show when somebody wants to see them')
  const [api] = panel.findAll({ type: 'Collapsible' })
  await panel.toggle(api)
  const files = { label: 'Files in api' }
  await panel.selectItem(files, 'src/a.ts')
  // A folder only opens and closes.
  await panel.selectItem(files, 'src/')
  const parts = ['api\nstores\ntask:1', 'web\nstores\ntask:1']
  assert.deepEqual(asked('openReview'), [{ workspaceId: here.id, id: 'one', parts }, { workspaceId: here.id, id: 'one', parts, part: parts[0], path: 'src/a.ts' }])
  isClean()
})

test('says where to do the next step, and goes there', async () => {
  const next = { tone: 'success' as const, title: 'Merge api #1 first', text: 'web waits for it.', inSourceControl: false, links: [{ label: 'api #1', url: 'https://github.com/example/api/pull/1' }] }
  await open({ details: { one: detail('one'), two: detail('two', { next, isHere: false }) } })
  await press('Change one')
  await press('Open Source Control')
  assert.deepEqual(asked('openSourceControl'), [{ workspaceId: here.id, root: '/tasks/stores' }])
  assert.ok(!sees('Open workspace'), 'it is already open')
  await press('← All changes')
  await press('Change two')
  assert.ok(sees('Open api #1 ↗') && !sees('Open Source Control'))
  await press('Open workspace')
  assert.deepEqual(asked('openWorkspace'), [{ root: '/tasks/stores' }])
  isClean()
})

test('stays with an open change when an agent gives it another name, and goes back when it is gone', async () => {
  const world: World = { details: { one: detail('one') } }
  await open(world)
  await press('Change one')
  world.details = { x: detail('described:x', { title: 'Call sellers stores' }) }
  await panel.post('changed', null)
  assert.ok(sees('Call sellers stores') && sees('What api adds'))
  world.details = {}
  await panel.post('changed', null)
  assert.ok(sees('Other changes') && !sees('What api adds'))
  isClean()
})

test('says what is wrong, and keeps what it knows', async () => {
  const world: World = { trouble: "The worker can't start." }
  await open(world)
  assert.ok(sees("The worker can't start."))
  Object.assign(world, { trouble: '', details: { one: detail('one') } })
  await press('Try again')
  await press('Change one')
  world.refuse = 'This workspace is no longer open in Orca.'
  await press('Review all changes')
  assert.ok(sees('This workspace is no longer open in Orca.') && sees('What api adds'))
  world.refuse = ''
  await press('Review all changes')
  assert.ok(!sees('This workspace is no longer open in Orca.'))
})

test('shows every answer, also while something keeps changing', async () => {
  const world: World = {}
  await open(world)
  let looks = 0
  const shown: boolean[] = []
  world.onLook = async () => {
    // By the time it asks again, what it heard before has to be there.
    await new Promise((resolve) => setTimeout(resolve, 50))
    if (looks) shown.push(sees(`Change ${looks}`))
    world.view = { changes: [card(`${++looks}`)] }
    if (looks < 4) void panel.post('changed', null)
  }
  await panel.post('changed', null)
  assert.deepEqual(shown, [true, true, true])
  isClean()
})

test('an answer about the last workspace comes too late', async () => {
  const world: World = {}
  await open(world)
  world.view = { changes: [card('old')] }
  const seen: boolean[] = []
  let hasMoved = false
  world.onLook = async () => {
    if (hasMoved) return void seen.push(sees('Change old'))
    hasMoved = true
    void goTo(elsewhere)
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  await panel.post('changed', null)
  assert.deepEqual(seen, [false])
  assert.ok(sees('Other') && !sees('Change old'))
  isClean()
})

test('another workspace never shows the changes of the last one', async () => {
  await open()
  await goTo(elsewhere)
  assert.ok(sees('Other') && sees('Nothing in progress') && !sees('Change one'))
  await panel.emit('workspace.changed', { context: null })
  assert.ok(sees('No workspace open'))
  isClean()
})
