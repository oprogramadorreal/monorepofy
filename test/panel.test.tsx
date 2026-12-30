// Run with `orca plugin test .`: these need the panel runtime that Orca ships.
import { afterEach, assert, mockHost, mount, test, type TestPanel } from 'orca/testing'
import * as panelModule from '../src/panel'
import type { Branch, Card, Detail, File, Files, Group, Job, Part, Question, Repo, View } from '../src/protocol'

const here = { id: 'identity:shop', name: 'shop', isOnThisComputer: true }
const elsewhere = { id: 'identity:other', name: 'other', isOnThisComputer: true }
const size = { files: 2, added: 5, removed: 1, viewed: 0, changedAgain: 0 }

const card = (id: string, more: Partial<Card> = {}): Card => ({
  id, title: `Change ${id}`, branch: 'stores', authors: ['Claude'], repos: ['api', 'web'], way: 'api → web', hasOrder: true, size, uncommitted: 0, pulls: { all: 0, merged: 0 },
  next: { tone: 'warning', title: "Commit what's left in web", text: "1 file isn't in a commit yet.", inSourceControl: true, places: [], links: [] }, approval: null, place: { root: '/tasks/stores', name: 'stores' }, elsewhere: null, isHere: true, isFinished: false, changedAt: 1, ...more
})
const file = (path: string, added: number, removed: number, more: Partial<File> = {}): File => ({ path, status: 'M', added, removed, seen: 'new', ...more })
const files = (...some: File[]): Files => ({ size: { ...size, files: some.length }, files: some, more: 0, problem: '' })
const part = (repo: string, more: Partial<Part> = {}): Part => ({
  id: `${repo}\nstores\ntask:1`, repo, about: null, step: 1, purpose: `What ${repo} adds`, branch: 'stores', where: '', root: null, size, commits: 1, pull: null, notes: [{ tone: 'warning', text: `Something about ${repo}` }],
  loose: files(), committed: files(file('src/a.ts', 4, 0, { status: 'A' }), file('README.md', 1, 1, { seen: 'viewed' })), ...more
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
/** The lists of files that are open, and the names of the files and folders in one of them. */
const allLists = () => panel.findAll({ type: 'List' }).filter(({ props }) => /^(Not c|C)ommitted in /.test(String(props.label)))
const lists = () => allLists().map(({ props }) => props.label)
const rowsIn = (list: string) => {
  const { path } = allLists().find(({ props }) => props.label === list)!
  return panel.findAll({ type: 'ListItem' }).filter((item) => item.path.startsWith(`${path}/`))
}
const nameOf = ({ text }: { text: string }) => text.trim().split(/\s/)[0]
const namesIn = (list: string) => rowsIn(list).map(nameOf)
const pressIn = (list: string, name: string) => panel.press(rowsIn(list).find((item) => nameOf(item) === name)!)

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
  assert.ok(!lists().length && !sees('Not committed') && !sees(/^Only uncommitted/), 'what is committed only shows when somebody wants to see it')
  await press('Committed')
  const list = 'Committed in api'
  // What isn't in a folder comes first. Below one, it would look like it's inside.
  assert.deepEqual(rowsIn(list).map(({ text, props }) => [text.replace(/\s+/g, ' ').trim(), props.icon]), [['README.md +1 −1', 'check'], ['src', 'expand'], ['a.ts new +4', 'file']])
  await pressIn(list, 'a.ts')
  // Pressing a folder opens or closes it.
  await pressIn(list, 'src')
  assert.deepEqual(namesIn(list), ['README.md', 'src'])
  await pressIn(list, 'src')
  assert.deepEqual(namesIn(list), ['README.md', 'src', 'a.ts'])
  const parts = ['api\nstores\ntask:1', 'web\nstores\ntask:1']
  assert.deepEqual(asked('openReview'), [{ workspaceId: here.id, id: 'one', parts, view: 'all' }, { workspaceId: here.id, id: 'one', parts, view: 'committed', part: parts[0], path: 'src/a.ts' }])
  // Somebody can want the same file again, after they went on in the review or closed it.
  await pressIn(list, 'a.ts')
  assert.equal(asked('openReview').length, 3)
  await press('Committed')
  assert.deepEqual(lists(), [])
  isClean()
})

test('tells what is not committed apart from what is, also in the same file', async () => {
  const [api, web] = [part('api', { loose: files(file('src/a.ts', 2, 1)) }), part('web', { committed: files(), loose: files(file('b.ts', 9, 0)) })]
  await open({ view: { changes: [card('one', { uncommitted: 2 })] }, details: { one: detail('one', { uncommitted: 2, parts: [api, web] }) } })
  assert.ok(sees('2 not committed'), 'before somebody opens it')
  await press('Change one')
  assert.deepEqual(lists(), ['Not committed in api', 'Not committed in web'], 'these are open already')
  await press('Committed')
  await pressIn('Not committed in api', 'a.ts')
  await pressIn('Committed in api', 'a.ts')
  await press('Only uncommitted (2)')
  assert.deepEqual(asked('openReview').map(({ view: way, part: id, path }) => [way, id, path]), [['loose', api.id, 'src/a.ts'], ['committed', api.id, 'src/a.ts'], ['loose', undefined, undefined]])
  // Whoever closes one of them doesn't want it back when an agent writes the next file.
  await press('Not committed')
  await panel.post('changed', null)
  assert.deepEqual(lists(), ['Committed in api', 'Not committed in web'])
  isClean()
})

test('a folder that turns up while somebody looks is open, and one that they closed stays closed', async () => {
  const withFiles = (...some: File[]) => ({ one: detail('one', { uncommitted: some.length, parts: [part('api', { loose: files(...some) })] }) })
  const world: World = { details: withFiles(file('src/a.ts', 1, 0), file('lib/b.ts', 1, 0)) }
  await open(world)
  await press('Change one')
  const list = 'Not committed in api'
  assert.deepEqual(namesIn(list), ['src', 'a.ts', 'lib', 'b.ts'])
  await pressIn(list, 'lib')
  world.details = withFiles(file('src/a.ts', 1, 0), file('lib/b.ts', 1, 0), file('test/c.ts', 1, 0))
  await panel.post('changed', null)
  assert.deepEqual(namesIn(list), ['src', 'a.ts', 'lib', 'test', 'c.ts'])
  await pressIn(list, 'lib')
  assert.deepEqual(namesIn(list), ['src', 'a.ts', 'lib', 'b.ts', 'test', 'c.ts'])
  isClean()
})

test('the most files in the most repositories are not too much for Orca', async () => {
  // The worker shares them out, see `roomIn` in view.mjs.
  const some = (name: string, count: number) => ({ ...files(...Array.from({ length: count }, (_, index) => file(`src/a-long-name-for-a-folder-${index}/${name}-${index}.ts`, 1000 + index, 1000, { seen: 'changed' }))), more: 97 })
  const notes = [1, 2, 3].map((index) => ({ tone: 'warning' as const, text: `Something else ${index}` }))
  const full = (name: string, more: Partial<Part>) => part(name, { where: 'In another workspace', root: `/code/${name}`, notes, pull: { number: 1, url: 'https://github.com/example/api/pull/1', label: 'Open', tone: 'success' } as Part['pull'], ...more })
  for (const [repos, count] of [[2, 62], [30, 4]]) {
    const parts = Array.from({ length: repos }, (_, index) => full(`repository-${index}`, { loose: some('loose', count), committed: some('committed', count) }))
    await open({ details: { one: detail('one', { branch: null, place: null, parts }) } })
    await press('Change one')
    for (const item of panel.findAll({ role: 'button', text: 'Committed' })) await panel.press(item)
    assert.deepEqual([lists().length, namesIn(`Not committed in repository-${repos - 1}`).length], [repos * 2, count * 2])
    assert.ok(sees('And 97 more files in the review.'))
    isClean()
    await panel.unmount()
  }
  // With more repositories, there are no lists.
  const parts = Array.from({ length: 100 }, (_, index) => {
    const { loose, committed, ...others } = full(`repository-${index}`, {})
    return others
  })
  await open({ details: { one: detail('one', { branch: null, place: null, uncommitted: 9, parts }) } })
  await press('Change one')
  assert.ok(sees('Only uncommitted (9)') && sees("There are too many repositories to list their files here. They're in the review."))
  assert.deepEqual(lists(), [])
  isClean()
})

test('never calls something a local change that Git could not compare', async () => {
  const problem = "Git can't compare 1 file with the last commit."
  await open({ details: { one: detail('one', { uncommitted: 1, parts: [part('api', { loose: { ...files(), problem } })] }) } })
  await press('Change one')
  assert.ok(sees(problem) && !sees('Not committed') && sees('Committed'))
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
  // Taking it back is one press, and at the top of both tabs.
  assert.ok(panel.find({ role: 'button', text: 'Show separately' }))
  await goToRepositories()
  await press('Show separately')
  assert.deepEqual(asked('group').at(-1), { workspaceId: here.id, id: group.id, mark: group.mark, isTogether: false })
  world.view = { project: { name: 'api', repos: 0, isTask: false, isMultiRepo: false }, changes: [], quiet: [], group: { ...group, isTogether: false, isAsked: false, why: 'You chose to keep api, docs and web separate.' } }
  await panel.post('changed', null)
  assert.ok(sees('Only one repository here') && sees('You chose to keep api, docs and web separate.') && !sees('Keep them separate'))
  // It's still only one when a worktree of it is inside.
  world.view = { ...world.view, project: { name: 'api', repos: 1, isTask: false, isMultiRepo: false } }
  await panel.post('changed', null)
  assert.ok(sees('You chose to keep api, docs and web separate.'))
  await goToRepositories()
  assert.ok(sees('You chose to keep api, docs and web separate.'))
  await press('Show them together')
  assert.deepEqual(asked('group').at(-1), { workspaceId: here.id, id: group.id, mark: group.mark, isTogether: true })
  isClean()
})

test('a repository with others inside of it still says that it is in a group', async () => {
  const world: World = { view: { project: { name: 'api', repos: 2, isTask: false, isMultiRepo: false }, group: { ...group, isTogether: false, isAsked: true, why: 'Nobody can tell.' } } }
  await open(world)
  assert.ok(sees('Change one') && !sees('Do these belong together?') && !sees(/you're in api/))
  await goToRepositories()
  assert.ok(sees('Pull all') && !sees('Pull all 3'))
  await panel.toggle({ label: 'Also in a group with docs, web' })
  assert.ok(sees('Nobody can tell.'))
  const answer = { workspaceId: here.id, id: group.id, mark: group.mark, isTogether: true }
  await press('Show them together')
  // The same is at the top of both tabs, where the way back is too.
  await press('Show with its group')
  assert.deepEqual(asked('group'), [answer, answer])
  world.view = { ...world.view, group: { ...group, isTogether: false, isAsked: false, why: 'You chose to keep api, docs and web separate.' } }
  await panel.post('changed', null)
  assert.ok(sees('You chose to keep api, docs and web separate.') && !sees('Only one repository here'))
  isClean()
})
