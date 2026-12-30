// Run with `orca plugin test .`: these need the panel runtime that Orca ships.
import { afterEach, assert, mockHost, mount, test, type TestPanel } from 'orca/testing'
import * as panelModule from '../src/panel'
import type { Branch, Card, Detail, Group, Job, Part, Question, Repo, View } from '../src/protocol'

const here = { id: 'identity:shop', name: 'shop', isOnThisComputer: true }
const elsewhere = { id: 'identity:other', name: 'other', isOnThisComputer: true }
const size = { files: 2, added: 5, removed: 1, viewed: 0, changedAgain: 0 }

const card = (id: string, more: Partial<Card> = {}): Card => ({
  id, title: `Change ${id}`, branch: 'stores', authors: ['Claude'], repos: ['api', 'web'], way: 'api → web', hasOrder: true, size, pulls: { all: 0, merged: 0 },
  next: { tone: 'warning', title: "Commit what's left in web", text: "1 file isn't in a commit yet.", inSourceControl: true, places: [], links: [] }, approval: null, place: { root: '/tasks/stores', name: 'stores' }, elsewhere: null, isHere: true, isFinished: false, changedAt: 1, ...more
})
const part = (repo: string, more: Partial<Part> = {}): Part => ({
  id: `${repo}\nstores\ntask:1`, repo, about: null, step: 1, purpose: `What ${repo} adds`, branch: 'stores', where: '', root: null, size, commits: 1, pull: null, notes: [{ tone: 'warning', text: `Something about ${repo}` }],
  files: [{ path: 'src/a.ts', status: 'A', added: 4, removed: 0, seen: 'new', isLoose: false }, { path: 'README.md', status: 'M', added: 1, removed: 1, seen: 'viewed', isLoose: true }], moreFiles: 0, ...more
})
const detail = (id: string, more: Partial<Detail> = {}): Detail => ({ ...card(id), why: 'Because people say store.', reason: 'Claude described them as one change.', untouched: ['docs'], parts: [part('api'), part('web', { step: 2 })], ...more })
const repo = (name: string, more: Partial<Repo> = {}): Repo => ({ repo: name, branch: 'main', commit: null, mark: `mark-${name}`, folder: `/code/${name}`, home: 'main', isHome: true, follows: 'origin/main', notes: [], pull: null, work: null, fetchedAt: 1, whyNoPull: '', whyNoFetch: '', isMine: false, where: '', root: null, ...more })
const everyone = [repo('api', { branch: 'stores', isHome: false, follows: 'origin/stores', work: { id: 'one', title: 'Change one' }, notes: [{ tone: 'neutral', text: '1 not pushed' }] }), repo('web', { branch: 'stores', isHome: false, follows: 'fork/stores' }), repo('docs', { notes: [{ tone: 'accent', text: '2 to pull' }] })]
const all = (rows: Repo[] = everyone) => ({ rows, home: 'main', isTask: false, ownBranch: null, fetchedAt: 1, unfetched: 0, away: [] })
const view = (more: Partial<View> = {}): View => ({
  project: { name: 'Shop', repos: 3, isTask: false, isMultiRepo: true }, group: null, changes: [card('one'), card('two', { isHere: false })], finished: [], loose: [], waiting: [], quiet: ['docs'], older: [], leftOut: [], problems: [],
  github: { at: 1, problem: null, missing: [], isUsed: true }, detail: null, repositories: all(), at: 1, ...more
})
const job = (more: Partial<Job> = {}): Job => ({ kind: 'pull', at: 5, only: null, isRunning: true, isStopping: false, done: 1, total: 3, tone: 'accent', title: 'Pulling 1 of 3', text: 'web', open: [], fine: [], failed: [], summary: null, ...more })
const branch = (name: string, more: Partial<Branch> = {}): Branch => ({ name, remote: null, at: 1, isCurrent: false, where: null, ...more })

const reviews = { login: 'ana', at: 1, problem: null, isKnown: true, count: 0, more: 0, changes: [] }

let panel: TestPanel
afterEach(() => panel?.unmount())

type World = {
  view?: Partial<View>; details?: Record<string, Detail>; trouble?: string; refuse?: string; onLook?: () => Promise<void>
  job?: Job | null; summarize?: () => Promise<Job>; branches?: Branch[]; answer?: { job: Job | null; question: Question | null }; onAct?: () => Promise<void>
}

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
        if (workspaceId === elsewhere.id) return { workspace: elsewhere, view: other, job: null, againInMs: 30_000, reviews, isForReviews: false }
        const details = Object.values(world.details ?? {})
        const found = wanted && (details.find(({ id }) => id === wanted.id) ?? details.find(({ parts }) => parts.some(({ id }) => wanted.parts.includes(id))))
        return { workspace: here, view: view({ ...world.view, detail: found ?? null }), job: world.job ?? null, againInMs: 30_000, reviews, isForReviews: false }
      },
      openReview: act, openWorkspace: act, openSourceControl: act, group: act, stop: act,
      summarize: () => world.summarize!(),
      forget: () => {
        world.job = null
        return act()
      },
      act: async () => {
        await world.onAct?.()
        act()
        return world.answer ?? { job: null, question: null }
      },
      branches: () => ({ branches: world.branches ?? [], more: 0 })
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
  const next = { tone: 'success' as const, title: 'Merge api #1 first', text: 'web waits for it.', inSourceControl: false, places: [], links: [{ label: 'api #1', url: 'https://github.com/example/api/pull/1' }] }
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

// ---- The second tab ------------------------------------------------------------------------------

const goToRepositories = () => panel.select({ label: 'Monorepofy' }, 'repositories')
const isDisabled = (name: string) => Boolean(panel.find({ role: 'button', text: name })?.props.disabled)
const marks = (...names: string[]) => names.map((name) => ({ repo: name, folder: `/code/${name}`, mark: `mark-${name}` }))

test('shows which branch every repository is on, and pulls all of them', async () => {
  const world: World = { answer: { job: job(), question: null } }
  await open(world)
  await goToRepositories()
  assert.ok(sees('Not on main (2)') && sees('On main (1)') && sees('2 to pull') && !sees('In this workspace'))
  assert.equal(panel.persisted.workspace.tab, 'repositories')
  await press('Pull all')
  assert.deepEqual(asked('act'), [{ workspaceId: here.id, action: 'pull', isOne: false, sure: [], repos: marks('api', 'web', 'docs') }])
  assert.ok(panel.find({ label: 'Pulling 1 of 3' }) && isDisabled('Pull all') && isDisabled('Fetch all') && isDisabled('Switch to main'))
  await panel.post('progress', { workspaceId: here.id, job: job({ done: 2, title: 'Pulling 2 of 3', text: 'docs' }) })
  assert.ok(panel.find({ label: 'Pulling 2 of 3' }))
  // Somebody can have pressed something in another workspace too.
  await panel.post('progress', { workspaceId: elsewhere.id, job: job({ title: 'Pulling 9 of 9' }) })
  assert.ok(panel.find({ label: 'Pulling 2 of 3' }))
  await press('Stop')
  assert.ok(isDisabled('Stopping') && asked('stop').length === 1)
  world.job = job({ isRunning: false, done: 3, tone: 'warning', title: '1 updated · 1 skipped · 1 failed', text: '', open: [{ repos: ['web'], tone: 'danger', text: "Can't reach origin. Are you online?" }], fine: [{ repo: 'docs', text: '2 new commits' }], failed: [{ repo: 'web', folder: '/code/web', branch: 'stores' }] })
  await panel.post('progress', { workspaceId: here.id, job: world.job })
  assert.ok(sees('1 updated · 1 skipped · 1 failed') && sees("Can't reach origin. Are you online?") && !isDisabled('Pull all'))
  await press('Try again')
  assert.deepEqual(asked('act')[1], { workspaceId: here.id, action: 'pull', isOne: false, sure: [], repos: marks('web') })
  await panel.post('progress', { workspaceId: here.id, job: world.job })
  await press('Close')
  assert.ok(!sees('1 updated · 1 skipped · 1 failed') && asked('forget').length === 1)
  isClean()
})

test('says what became of a pull only together with the rows that it is about', async () => {
  const world: World = { job: job() }
  await open(world)
  await goToRepositories()
  const theirs = job({ isRunning: false, done: 3, tone: 'warning', title: '1 updated · 1 failed', open: [{ repos: ['web'], tone: 'danger', text: 'No answer.' }], failed: [{ repo: 'web', folder: '/code/web', branch: 'stores' }], summary: { state: 'none', problem: '' } })
  const isWaiting = () => sees('Pulling 1 of 3') && !sees('1 updated · 1 failed') && !sees('Try again') && !sees('Summarize changes') && isDisabled('Pull all')
  // The worker can't answer right now.
  world.trouble = 'Orca is busy.'
  await panel.post('progress', { workspaceId: here.id, job: theirs })
  assert.ok(isWaiting() && sees('Orca is busy.'))
  // Or it takes a while.
  world.trouble = undefined
  world.job = theirs
  const waited: boolean[] = []
  world.onLook = async () => {
    await new Promise((resolve) => setTimeout(resolve, 50))
    waited.push(isWaiting())
  }
  await panel.post('progress', { workspaceId: here.id, job: theirs })
  assert.deepEqual(waited, [true])
  assert.ok(sees('1 updated · 1 failed') && sees('Try again') && sees('Summarize changes') && !isDisabled('Pull all'))
  // The workspace has another folder now, so the worker doesn't say anything about the old one.
  world.job = job()
  await panel.post('changed', null)
  world.job = null
  await panel.post('progress', { workspaceId: here.id, job: theirs })
  assert.ok(!sees('Pulling 1 of 3') && !sees('1 updated · 1 failed') && !sees('Try again') && !isDisabled('Pull all'))
  isClean()
})

test('has an agent sum up what a pull brought, and says how that goes', async () => {
  const done = (state: 'none' | 'open', problem = '') => job({ isRunning: false, done: 3, tone: 'success', title: '2 updated', text: '', fine: [{ repo: 'docs', text: '2 new commits' }], summary: { state, problem } })
  const world: World = { job: done('none') }
  const states: boolean[] = []
  world.summarize = async () => {
    await new Promise((resolve) => setTimeout(resolve, 50))
    states.push(isDisabled('Opening'))
    return (world.job = done('open'))
  }
  await open(world)
  await goToRepositories()
  // Nobody has to open "What changed" to find it.
  assert.match(String(panel.find({ role: 'button', text: 'Summarize changes' })?.props.tooltip), /default agent .* new tab/)
  await press('Summarize changes')
  assert.deepEqual([asked('summarize'), states, isDisabled('Summarize again'), sees('2 updated')], [[{ workspaceId: here.id, at: 5 }], [true], false, true])
  world.summarize = async () => { throw new Error('Nobody knows this pull anymore.') }
  await press('Summarize again')
  assert.ok(sees('Nobody knows this pull anymore.') && !isDisabled('Summarize again'))
  // What went wrong stays there when the panel looks at everything again, because the worker knows it too.
  world.job = done('none', 'Choose a default agent first.')
  await panel.post('changed', null)
  await panel.post('changed', null)
  assert.ok(sees('Choose a default agent first.') && !isDisabled('Summarize changes'))
  world.job = job({ isRunning: false, title: '3 had nothing new' })
  await panel.post('changed', null)
  assert.ok(sees('3 had nothing new') && !sees(/^Summarize/))
  isClean()
})

test('says what will happen before all of them go to another branch', async () => {
  const ask = { action: 'switch' as const, isOne: false, sure: ['plan'], repos: [{ repo: 'api', folder: '/code/api', mark: 'mark-api', to: 'main' }] }
  const question: Question = { tone: 'accent', title: 'Switch 1 repository to main?', text: '', moves: [{ repo: 'api', text: 'stores → main' }], stays: [{ repos: ['web'], text: '2 files not committed.' }], confirm: 'Switch', ask }
  const world: World = { answer: { job: null, question } }
  await open(world)
  await goToRepositories()
  await press('Switch to main')
  assert.deepEqual(asked('act'), [{ workspaceId: here.id, action: 'switch', isOne: false, sure: [], repos: marks('api', 'web').map((item) => ({ ...item, to: 'main' })) }])
  assert.ok(sees('Switch 1 repository to main?') && sees('api: stores → main') && sees('web: 2 files not committed.'))
  await press('Cancel')
  assert.ok(!sees('Switch 1 repository to main?') && asked('act').length === 1)
  await press('Switch to main')
  world.answer = { job: job({ kind: 'switch', only: 'api', total: 1, done: 0, title: 'Switching api', text: '' }), question: null }
  await press('Switch')
  assert.deepEqual(asked('act')[2], { workspaceId: here.id, ...ask })
  assert.ok(panel.find({ label: 'Switching api' }) && !sees('Stop'), 'a single one is over before anybody could stop it')
  isClean()
})

test('opens one repository, and goes to one of its branches', async () => {
  const many = Array.from({ length: 60 }, (_, index) => branch(`try-${index}`))
  const world: World = { branches: [branch('stores', { isCurrent: true }), branch('main'), branch('login', { remote: 'origin' }), branch('search', { where: 'Search' }), ...many], details: { one: detail('one') } }
  await open(world)
  await goToRepositories()
  await press('api')
  assert.ok(sees('On stores') && sees('Part of “Change one”') && sees('And 14 more branches. Search to find them.'))
  assert.deepEqual(asked('branches'), [{ workspaceId: here.id, repo: 'api' }])
  const item = (name: string) => panel.findAll({ type: 'ListItem' }).find(({ text }) => text.startsWith(name))
  assert.deepEqual(['stores', 'main', 'login', 'search'].map((name) => item(name)?.props.disabled), [true, false, false, true])
  assert.ok(sees('Only on origin') && sees('Checked out in Search'))
  await panel.type({ label: 'Find a branch' }, 'LOG')
  assert.ok(!sees('try-1') && sees('login'))
  await panel.press(item('login')!)
  assert.deepEqual(asked('act'), [{ workspaceId: here.id, action: 'switch', isOne: true, sure: [], repos: [{ repo: 'api', folder: '/code/api', mark: 'mark-api', to: 'login', remote: 'origin' }] }])
  await press('Pull')
  assert.deepEqual(asked('act')[1], { workspaceId: here.id, action: 'pull', isOne: true, sure: [], repos: marks('api') })
  // What became of the others is on the first page.
  world.job = job({ isRunning: false, title: '3 updated' })
  await panel.post('changed', null)
  assert.ok(!sees('3 updated'))
  await press('See what changed')
  assert.ok(sees('What api adds'))
  await goToRepositories()
  await press('← All repositories')
  assert.ok(sees('3 updated') && sees('Not on main (2)'))
  await press('web')
  assert.ok(sees('On stores, which follows fork/stores'))
  isClean()
})

test('changes nothing while the panel still shows the last workspace', async () => {
  const world: World = {}
  await open(world)
  await goToRepositories()
  const states: boolean[] = []
  // Only the answer about the new one says what the buttons are about.
  world.onLook = async () => {
    await new Promise((resolve) => setTimeout(resolve, 50))
    states.push(isDisabled('Pull all'))
  }
  await panel.emit('workspace.changed', { context: { workspaceId: 'identity:third', displayName: 'third', branch: 'main', terminals: [] } })
  assert.deepEqual([states, isDisabled('Pull all')], [[true], false])
  isClean()
})

test('says what went wrong with a button, and lets somebody press again', async () => {
  const world: World = { refuse: 'This workspace is no longer open in Orca.' }
  await open(world)
  await goToRepositories()
  await press('Fetch all')
  assert.ok(sees('This workspace is no longer open in Orca.') && !isDisabled('Fetch all'))
})

// ---- Repositories that are projects of their own in Orca, in one group -----------------------------

const group: Group = { id: 'group:shop', mark: 'shop', mine: 'api', names: ['api', 'docs', 'web'], isTogether: true, isAsked: false, why: 'They have a folder of their own.' }
const inGroup = [repo('api', { branch: 'stores', home: 'stores', isMine: true }), repo('web', { branch: 'stores', home: 'stores', where: 'web-stores', root: '/work/web-stores' }), repo('docs', { root: '/code/docs' })]

test('in one repository of a group, it says where that is, and that the buttons are for all of them', async () => {
  const world: World = { view: { group, repositories: { ...all(inGroup), ownBranch: 'stores' } }, answer: { job: job(), question: null } }
  await open(world)
  assert.ok(sees(/· you're in api/))
  await goToRepositories()
  assert.ok(sees('This workspace') && sees('Also on stores (1)') && sees('On main (1)') && sees('in web-stores'))
  assert.ok(sees('These buttons are for every repository below, not only for api. Press a repository to do it only there.'))
  await press('Pull all 3')
  assert.deepEqual(asked('act'), [{ workspaceId: here.id, action: 'pull', isOne: false, sure: [], repos: marks('api', 'web', 'docs') }])
  // Somebody else in the group can have started it, in another workspace.
  await panel.post('progress', { workspaceId: elsewhere.id, group: group.id, job: job({ done: 2, title: 'Pulling 2 of 3' }) })
  assert.ok(panel.find({ label: 'Pulling 2 of 3' }))
  await panel.post('progress', { workspaceId: elsewhere.id, group: 'group:other', job: job({ title: 'Pulling 9 of 9' }) })
  assert.ok(panel.find({ label: 'Pulling 2 of 3' }))
  await press('web')
  assert.ok(sees("In web-stores, because it's on the same branch as this workspace"))
  await press('Open workspace')
  assert.deepEqual(asked('openWorkspace'), [{ root: '/work/web-stores' }])
  isClean()
})

test("opens the Source Control of the repository that needs it, because each one has its own", async () => {
  const next = { tone: 'warning' as const, title: "Commit what's left in api and web", text: '', inSourceControl: true, places: [{ repo: 'api', root: '/code/api' }, { repo: 'web', root: '/work/web-stores' }], links: [] }
  await open({ view: { group }, details: { one: detail('one', { next, parts: [part('api'), part('web', { where: 'In web-stores', root: '/work/web-stores' })] }) } })
  await press('Change one')
  await press('Source Control of web')
  assert.deepEqual(asked('openSourceControl'), [{ workspaceId: here.id, root: '/work/web-stores' }])
  isClean()
})

test('asks once whether a group belongs together, and somebody can change their mind', async () => {
  const world: World = { view: { project: { name: 'api', repos: 0, isTask: false, isMultiRepo: false }, changes: [], quiet: [], group: { ...group, isTogether: false, isAsked: true, why: 'Nobody can tell.' } } }
  await open(world)
  assert.ok(sees('Do these belong together?') && sees('Nobody can tell.') && sees('docs'))
  // There's nothing else in the panel that could say why it didn't work.
  world.refuse = "Orca doesn't say right now."
  await press('Show them together')
  assert.ok(sees("Orca doesn't say right now.") && sees('Do these belong together?'))
  world.refuse = undefined
  await press('Show them together')
  assert.deepEqual(asked('group').at(-1), { workspaceId: here.id, id: group.id, mark: group.mark, isTogether: true })
  world.view = { group, repositories: { ...all(inGroup), ownBranch: 'stores' } }
  await panel.post('changed', null)
  assert.ok(!sees('Do these belong together?') && sees('Change one'))
  await goToRepositories()
  await panel.toggle({ label: 'Why these belong together' })
  await press('Keep them apart')
  assert.deepEqual(asked('group').at(-1), { workspaceId: here.id, id: group.id, mark: group.mark, isTogether: false })
  isClean()
})

test('a repository with others inside of it still says that it is in a group', async () => {
  await open({ view: { project: { name: 'api', repos: 2, isTask: false, isMultiRepo: false }, group: { ...group, isTogether: false, isAsked: true, why: 'Nobody can tell.' } } })
  assert.ok(sees('Change one') && !sees('Do these belong together?') && !sees(/you're in api/))
  await goToRepositories()
  assert.ok(sees('Pull all') && !sees('Pull all 3'))
  await panel.toggle({ label: 'Also in a group with docs, web' })
  await press('Show them together')
  assert.deepEqual(asked('group'), [{ workspaceId: here.id, id: group.id, mark: group.mark, isTogether: true }])
  isClean()
})
