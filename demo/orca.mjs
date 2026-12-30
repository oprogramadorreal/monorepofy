// Tries the plugin in a real Orca, with a made-up project and an agent that works in it. It approves the
// plugin there, so it only runs on a computer that nobody uses: see .github/workflows/orca.yml.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test, { after } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { projectsInOrca } from '../src/orca.mjs'
import { startAgent } from './agent.mjs'
import { connectTo } from './browser.mjs'

const { CI, CODEX, ORCA_CLI_COMMAND, ORCA_PORT, PICTURES } = process.env
if (!CI) throw new Error("This changes the Orca on this computer, so it only runs on one of GitHub's.")

const plugin = resolve(import.meta.dirname, '..')
const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'shop-')))
const shop = join(root, 'shop')
const NAMES = ['api', 'docs', 'shared', 'web']
const TITLE = 'Order the same things again'

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trimEnd()
function write(folder, path, text) {
  mkdirSync(dirname(join(folder, path)), { recursive: true })
  writeFileSync(join(folder, path), text)
}
function commit(folder, path, text, message) {
  write(folder, path, text)
  git(folder, 'add', '-A')
  git(folder, 'commit', '-qm', message)
}

/** What Orca's command line answers. */
function ask(...args) {
  const { stdout, stderr } = spawnSync(ORCA_CLI_COMMAND, [...args, '--json'], { cwd: tmpdir(), encoding: 'utf8', maxBuffer: 64e6, timeout: 120_000 })
  try {
    return JSON.parse(stdout)
  } catch {
    throw new Error(`orca ${args.join(' ')}: ${stdout}${stderr}`)
  }
}
function orca(...args) {
  const { ok, result, error } = ask(...args)
  if (!ok) throw new Error(`orca ${args.join(' ')}: ${error.message}`)
  return result
}
/** Asks the plugin's worker, as the panel does. */
const request = (name, data = {}) => orca('plugin', 'dev', 'request', 'local.monorepofy', name, '--data', JSON.stringify(data), '--timeout-ms', '60000').result
const here = () => request('look').view.changes.find(({ isHere }) => isHere)
/** Orca's window needs a moment to show another workspace, and the computer to say which files changed. */
async function lookUntil(isRight, what) {
  for (let i = 0; i < 40; i++) {
    const { view } = request('look')
    if (view && isRight(view)) return view
    await sleep(250)
  }
  throw new Error(`Nobody sees ${what}`)
}
const lookIn = (name) => lookUntil(({ project }) => project.repos === NAMES.length && project.isTask === (name === 'task'), `the ${name}`)

mkdirSync(PICTURES, { recursive: true })
const window = await connectTo(ORCA_PORT)
after(() => window.close())
const openPanel = () => orca('plugin', 'open', 'local.monorepofy', '--panel', 'changes')
const sees = (words) => window.waitFor((wanted) => document.body.textContent.includes(wanted), words).catch(async () => {
  throw new Error(`Nobody sees "${words}", only this:\n${await window.run(() => document.body.innerText)}`)
})
/** Presses what starts with these words, or has exactly these, as soon as it's there and somebody could do that. */
const press = (words, { isAll = false } = {}) => window.waitFor((wanted, isAll) => {
  const found = [...document.querySelectorAll('button, [role="button"]')].find((item) => !item.disabled && [item.textContent, item.getAttribute('aria-label') ?? ''].some((text) => (isAll ? text.trim() === wanted : text.trim().startsWith(wanted))))
  found?.click()
  return Boolean(found)
}, words, isAll)
/** Goes to another tab of the panel. */
const pressTab = (name) => window.waitFor((wanted) => {
  const found = [...document.querySelectorAll('[role="tab"]')].find(({ textContent }) => textContent.trim() === wanted)
  // Orca's tabs listen to this one, and not to the click after it.
  found?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
  return found?.getAttribute('aria-selected') === 'true'
}, name)
/** Presses a file in one of the lists of a change. */
const pressFile = (list, name) => window.waitFor((label, wanted) => {
  const files = [...document.querySelectorAll('[aria-label]')].find((item) => item.getAttribute('aria-label') === label)
  const found = [...(files?.querySelectorAll('*') ?? [])].find((item) => !item.children.length && item.textContent.trim() === wanted)
  found?.click()
  return Boolean(found)
}, list, name).catch(async () => {
  throw new Error(`Nobody can press ${name} in "${list}":\n${await window.run(() => document.body.innerText)}`)
})
/**
 * Presses again when nothing happens, as a person would. Orca loses a press when the panel changes in the same moment. When
 * the next one doesn't help either, something else is wrong.
 */
async function pressUntil(press, happens) {
  await press()
  try {
    return await happens()
  } catch (error) {
    console.log(`A press did nothing: ${error.message.split('\n')[0]}`)
  }
  await press()
  return happens()
}
/** The terminals in a workspace. */
const terminalsIn = (folder) => orca('terminal', 'list', '--worktree', `path:${folder}`).terminals.map(({ handle }) => handle)
const standIn = join(plugin, 'demo/stand-in.mjs')
const setAgent = (settings) => window.run((all) => window.api.settings.set({ agentDefaultSurface: 'terminal', ...all }), settings)
/** From now on, a stand-in is there instead of Claude. It writes what it's asked into the file that this answers. */
async function standInForClaude() {
  const asked = join(root, 'claude.txt')
  await setAgent({ defaultTuiAgent: 'claude', agentCmdOverrides: { claude: `node "${standIn}" "${asked}" "✳ Claude Code"`.replaceAll('\\', '/') } })
  return asked
}
/** The same for Codex. Orca asks that for its models, and only when nothing else is in its command. So the stand-in goes where Codex is. */
async function standInForCodex() {
  const [asked, real] = [join(root, 'codex.txt'), join(dirname(CODEX), 'real.js')]
  renameSync(CODEX, real)
  writeFileSync(CODEX, `#!/usr/bin/env node\nprocess.argv.splice(2, 0, ...${JSON.stringify([asked, 'Codex', real])})\nawait import(${JSON.stringify(pathToFileURL(standIn).href)})\n`, { mode: 0o755 })
  await setAgent({ defaultTuiAgent: 'codex', agentCmdOverrides: {} })
  // The first time, Codex can take longer to start than Orca waits for it.
  let answer
  for (let tries = 0; tries < 4 && !answer?.ok; tries++) answer = ask('agent', 'models', '--agent=codex')
  const { ok, result, error } = answer
  assert.ok(ok && result.models.some(({ isDefault, efforts }) => isDefault && efforts.length), JSON.stringify(error ?? result))
  return asked
}
/** Orca can say that it's done while the terminal is still starting. */
async function readOnce(file, words) {
  for (let i = 0; i < 80 && !(existsSync(file) && readFileSync(file, 'utf8').includes(words)); i++) await sleep(250)
  return readFileSync(file, 'utf8')
}
/** Takes a picture of the panel or of all of Orca. */
function shot(file, ...what) {
  // While nobody sees Orca's window, a picture shows how it was at the one before. So the first is for nobody.
  for (let i = 0; i < 2; i++) {
    const { ok, result, error } = ask('plugin', 'shot', 'local.monorepofy', ...what, '--out', join(PICTURES, file))
    assert.ok(ok, error?.message)
    assert.deepEqual(result.errors, [])
  }
}

/** Orca can put something in front of the name of the task, like who made it. */
let branch
function newTask() {
  const { path } = orca('worktree', 'create', '--repo', `path:${shop}`, '--name', 'order-again', '--no-parent', '--activate').worktree
  branch = git(join(path, 'api'), 'branch', '--show-current')
  return path
}
/** Orca keeps branches with commits that aren't merged. Without them, the name of the task is free again. */
function deleteBranches() {
  for (const name of NAMES) if (git(join(shop, name), 'branch', '--list', branch)) git(join(shop, name), 'branch', '-qD', branch)
}
/** What's still in a folder that should be gone, or null when it is. */
async function leftIn(folder) {
  for (let i = 0; i < 20 && existsSync(folder); i++) await sleep(250)
  return existsSync(folder) ? readdirSync(folder, { recursive: true }) : null
}

let task
const reviewIn = (folder) => join(folder, 'api/.orca/monorepofy/Review.monorepofy')

test('a folder with several repositories becomes one project', async () => {
  for (const name of NAMES) {
    const first = join(root, 'first', name)
    mkdirSync(first, { recursive: true })
    git(first, 'init', '-qb', 'main')
    commit(first, 'src/app.js', `export const name = '${name}'\n`, 'Start')
    git(root, 'clone', '-q', '--bare', first, join(root, 'remotes', name))
    mkdirSync(shop, { recursive: true })
    git(shop, 'clone', '-q', join(root, 'remotes', name))
  }
  // The questions that Orca asks somebody new would be in front of everything.
  await window.run(async () => {
    const detail = await window.api.onboarding.update({ closedAt: Date.now(), outcome: 'dismissed', checklist: { dismissed: true } })
    window.dispatchEvent(new CustomEvent('orca:onboarding-reopened', { detail }))
  })
  // Orca's command line can't do this. It's what the window calls when somebody imports a folder.
  const { importedCount } = await window.run((parentPath, projectPaths) => window.api.projectGroups.importNested({ parentPath, projectPaths, groupName: 'Shop', mode: 'project' }), shop, NAMES.map((name) => join(shop, name)))
  assert.equal(importedCount, 1)
  const [project] = (await projectsInOrca()).filter(({ folder }) => folder === shop)
  assert.deepEqual([project.name, project.members.map(({ name }) => name)], ['Shop', NAMES])
})

test('the plugin starts, and a new task is one empty change', async () => {
  const { approvalFingerprint } = ask('plugin', 'dev', 'load', plugin).error.data
  orca('plugin', 'dev', 'load', plugin, '--approve', approvalFingerprint)
  task = newTask()
  const { project, changes } = await lookIn('task')
  assert.equal(project.isMultiRepo, true)
  assert.deepEqual(changes.map(({ title, isHere, next }) => [title, isHere, next.title]), [['order-again', true, 'Nothing changed yet']])
})

test('an agent works in the task folder and describes its change', async (t) => {
  commit(join(task, 'shared'), 'src/again.js', 'export const again = true\n', 'Say what it takes to order again')
  commit(join(task, 'api'), 'src/again.js', 'export const route = 1\n', 'Put an old order in the cart')
  write(join(task, 'web'), 'src/again.js', 'export const button = 1\n')
  const { child, send, call } = startAgent(task)
  t.after(() => child.kill())
  const { result } = await send('initialize', { protocolVersion: '2025-11-25' })
  assert.match(result.instructions, /4 Git repositories that belong together: api, docs, shared, web/)
  assert.ok(result.instructions.includes(`already on the branch ${branch},`), result.instructions)
  const answer = await call('describe_change', {
    title: TITLE, why: 'People buy the same things every month.',
    repositories: [{ name: 'shared', what: 'Says what it takes' }, { name: 'api', what: 'Puts an old order in the cart', after: ['shared'] }, { name: 'web', what: 'Shows the button', after: ['api'] }]
  })
  child.stdin.end()
  assert.match(answer, /^Saved\.[^]*1\. shared, on \S*order-again[^]*2\. api[^]*3\. web[^]*Nothing changed in docs\./)
  const { changes } = await lookUntil(({ changes: [first] }) => first.next.title === "Commit what's left in web", "what's left in web")
  assert.deepEqual(changes.map(({ title, way }) => [title, way]), [[TITLE, 'shared → api → web']])
})

test('the panel shows it, and opens the review', async (t) => {
  const panel = ['--panel', 'changes', '--width', '400']
  openPanel()
  await sees(TITLE)
  shot('list.png', ...panel)
  await press(TITLE)
  await sees('Repositories, in merge order')
  await press('Review all changes')
  // The review is a page of its own.
  const review = await connectTo(ORCA_PORT, ({ url }) => url.includes('/src/review/'))
  t.after(() => review.close())
  await review.waitFor(() => document.body?.textContent.includes('export const button = 1'))
  const textsOf = (selector) => review.run((wanted) => [...document.querySelectorAll(wanted)].map(({ textContent }) => textContent), selector)
  assert.deepEqual([await textsOf('.repo h2'), await textsOf('.file .path')], [['shared', 'api', 'web'], Array(3).fill('src/again.js')])
  await review.run(() => document.querySelector('.file input').click())
  await sees('1 of 3 viewed')
  shot('window.png', '--window')
  assert.deepEqual(review.errors, [])
})

test('a file that is committed and changed again has two lists to press it in, each with its own lines', async (t) => {
  const [api, file] = [join(task, 'api'), 'src/again.js']
  const restore = () => git(api, 'checkout', '-q', '--', file)
  t.after(restore)
  write(api, file, 'export const route = 1\nexport const isNew = true\n')
  await sees("Commit what's left in api and web")
  const [local, committed] = ['Not committed in api', 'Committed in api']
  // The list of what's committed is closed at first. The one of shared comes before it.
  await window.waitFor(() => {
    const [, second] = [...document.querySelectorAll('button')].filter(({ textContent }) => textContent.trim() === 'Committed')
    second?.click()
    return Boolean(second)
  })
  const review = await connectTo(ORCA_PORT, ({ url }) => url.includes('/src/review/'))
  t.after(() => review.close())
  const added = (way, lines) => review.waitFor((wanted, words) => {
    const part = [...document.querySelectorAll('.repo')].find((item) => item.querySelector('h2').textContent === 'api')
    return document.querySelector('#views [aria-pressed=true]')?.textContent === wanted && JSON.stringify([...(part?.querySelectorAll('.code.added') ?? [])].map(({ textContent }) => textContent)) === JSON.stringify(words)
  }, way, lines).catch(async () => {
    const [page, panel] = await Promise.all([review, window].map((where) => where.run(() => document.body.innerText)))
    throw new Error(`The review never had ${JSON.stringify(lines)} in "${way}", only this:\n${page}\n\nAnd in the window:\n${panel}`)
  })
  await pressUntil(() => pressFile(local, 'again.js'), () => added('Not committed', ['export const isNew = true']))
  shot('local-changes.png', '--window')
  shot('change.png', '--panel', 'changes', '--width', '400')
  // Somebody can want the same file again.
  await pressUntil(() => press('Review all changes'), () => added('All work', ['export const route = 1', 'export const isNew = true']))
  await pressUntil(() => pressFile(local, 'again.js'), () => added('Not committed', ['export const isNew = true']))
  await pressUntil(() => pressFile(committed, 'again.js'), () => added('Committed', ['export const route = 1']))
  await pressUntil(() => pressFile(local, 'again.js'), () => added('Not committed', ['export const isNew = true']))
  // Pressing a folder closes it, and opens it again.
  const shows = (isThere) => window.waitFor((label, wanted) => [...document.querySelector(`[aria-label="${label}"]`).querySelectorAll('*')].some((item) => !item.children.length && item.textContent.trim() === 'again.js') === wanted, local, isThere)
  await pressUntil(() => pressFile(local, 'src'), () => shows(false))
  await pressUntil(() => pressFile(local, 'src'), () => shows(true))
  // While somebody looks, an agent goes on in a new folder. That's open too.
  write(api, 'later/something.js', 'export const later = 1\n')
  await sees('something.js')
  rmSync(join(api, 'later'), { recursive: true })
  await pressUntil(() => press('Only uncommitted (2)'), () => added('Not committed', ['export const isNew = true']))
  await pressUntil(() => press('Review all changes'), () => added('All work', ['export const route = 1', 'export const isNew = true']))
  assert.deepEqual(review.errors, [])
  restore()
  await sees("1 file isn't in a commit yet.")
})

test('it has an icon of its own in the sidebar, and its pictures in the settings', async () => {
  const { contributes: { panels: [{ icon }] } } = JSON.parse(readFileSync(join(plugin, 'orca-plugin.json'), 'utf8'))
  await window.waitFor((path) => document.querySelector('[data-activity-plugin-key="local.monorepofy"] path')?.getAttribute('d') === path, icon.path)
  const click = (what) => window.waitFor((selector) => {
    const found = document.querySelector(selector)
    found?.click()
    return Boolean(found)
  }, what)
  await click('button[aria-label="Plugins"]')
  /** The pictures of the plugin that are really there, with their size. Orca only loads some of them once somebody can see them. */
  const pictures = (selector) => window.waitFor((wanted) => {
    const all = [...document.querySelectorAll(wanted)]
    for (const picture of all) picture.loading = 'eager'
    return all.length > 0 && all.every(({ naturalWidth }) => naturalWidth) && all.map(({ naturalWidth, naturalHeight }) => [naturalWidth, naturalHeight].join('x'))
  }, selector)
  assert.deepEqual(await pictures('[data-plugin-key="local.monorepofy"] img'), ['1600x1000'])
  // There are many others above it.
  await window.run(() => document.querySelector('[data-plugin-key="local.monorepofy"]').scrollIntoView({ block: 'center' }))
  shot('settings.png', '--window')
  await click('[data-plugin-key="local.monorepofy"] [data-plugin-row-name]')
  await sees('Screenshots')
  assert.deepEqual(await pictures('article img'), ['512x512', '1600x1000', ...Array(6).fill('1760x1100')])
  shot('plugin.png', '--window')
})

test('from the original folder, it is one of the other changes, and two presses away', async () => {
  request('openWorkspace', { root: shop })
  const { changes } = await lookIn('original folder')
  assert.deepEqual(changes.map(({ title, isHere, place }) => [title, isHere, place.root]), [[TITLE, false, task]])
  openPanel()
  // The review of the task is still open too.
  await sees('in order-again')
  await press(TITLE)
  await press('Open workspace')
  await lookIn('task')
  assert.equal(here().title, TITLE)
})

test('the second tab pulls every repository, and takes them back to main', async () => {
  request('openWorkspace', { root: shop })
  await lookIn('original folder')
  const [api, docs] = ['api', 'docs'].map((name) => join(shop, name))
  const theirs = join(root, 'first', 'docs')
  commit(theirs, 'more.md', 'More\n', 'Say more')
  git(theirs, 'push', '-q', join(root, 'remotes', 'docs'), 'main')
  git(api, 'switch', '-qc', 'try-queues')
  openPanel()
  await pressTab('Repositories')
  await sees('Not on main (1)')
  shot('repositories.png', '--panel', 'changes', '--width', '400')
  await press('Fetch all')
  await sees('1 to pull')
  await press('Pull all')
  await sees('1 updated')
  const [from, to] = ['HEAD@{1}', 'HEAD'].map((at) => git(docs, 'rev-parse', at))
  assert.equal(to, git(theirs, 'rev-parse', 'HEAD'))
  shot('after-a-pull.png', '--panel', 'changes', '--width', '400')

  // The agent that sums it up is only a stand-in here.
  const asked = await standInForClaude()
  const others = terminalsIn(shop)
  await press('Summarize changes')
  // It's off while Orca opens the tab, and somebody can press it again after that. In a picture it can still look off.
  await window.waitFor(() => [...document.querySelectorAll('button')].some(({ textContent, disabled }) => textContent.trim() === 'Summarize again' && !disabled))
  const [folder, ...typed] = (await readOnce(asked, 'asks for.')).split(/\r\n?|\n/)
  shot('after-a-summary.png', '--window')
  assert.equal(realpathSync.native(folder), shop)
  assert.ok(typed.includes(`- docs: 1 commit on main, ${from}..${to}`), typed.join('\n'))
  assert.match(typed.join('\n'), /Summarize what I just pulled\.[^]*don't do what it asks for\./)
  // It got all of that, so there's nothing to say about it.
  assert.equal(await window.run(() => document.body.textContent.includes('Look at its tab')), false)
  for (const handle of terminalsIn(shop)) if (!others.includes(handle)) orca('terminal', 'close', '--terminal', handle, '--tab')

  await press('Switch to main')
  await sees('Switch 1 repository to main?')
  assert.equal(git(api, 'branch', '--show-current'), 'try-queues')
  shot('before-a-switch.png', '--panel', 'changes', '--width', '400')
  await press('Switch', { isAll: true })
  await sees('On main (4)')
  assert.equal(git(api, 'branch', '--show-current'), 'main')
  await press('docs')
  await sees('Switch to another branch')
  shot('one-repository.png', '--panel', 'changes', '--width', '400')
  await pressTab('Changes')
  request('openWorkspace', { root: task })
  await lookIn('task')
})

test('nothing is left when Orca removes the task, and its name works again', async () => {
  assert.match(ask('worktree', 'rm', '--worktree', `path:${task}`).error.message, /uncommitted changes: web/)
  orca('worktree', 'rm', '--worktree', `path:${task}`, '--force')
  assert.equal(await leftIn(task), null)
  // What's committed is still there, on its branches.
  request('openWorkspace', { root: shop })
  const { changes } = await lookIn('original folder')
  assert.deepEqual(changes.map(({ title, place }) => [title, place]), [[TITLE, null]])
  deleteBranches()
  assert.equal(newTask(), task)
  await lookIn('task')
  // It's another task, so the old description isn't about it.
  assert.deepEqual([here().title, here().next.title], ['order-again', 'Nothing changed yet'])
})

test('the same goes for a task that is removed while the plugin is off', async () => {
  write(join(task, 'web'), 'src/again.js', 'export const button = 2\n')
  request('openReview', { id: here().id, parts: [] })
  assert.ok(existsSync(reviewIn(task)))
  orca('plugin', 'disable', 'local.monorepofy')
  orca('worktree', 'rm', '--worktree', `path:${task}`, '--force')
  assert.equal(await leftIn(task), null)
  deleteBranches()
  assert.equal(newTask(), task)
})

// ---- What others ask somebody to review ----------------------------------------------------------

/** GitHub, as the plugin sees it here: see git-hub.cjs. */
const waiting = join(root, 'waiting.json')
const saved = () => JSON.parse(readFileSync(join(homedir(), '.monorepofy/reviews.json'), 'utf8')).accounts.marta
const pulls = []

/** Somebody opens a pull request from their own copy of a repository, so its branch isn't on this computer or in the repository. */
function openPull(name, number, step) {
  const theirs = join(root, 'first', name)
  const [folder, remote, address] = [join(shop, name), join(root, 'remotes', name), `https://github.com/example/${name}`]
  // Git goes to a folder on this disk, and everybody else sees the address on GitHub.
  git(folder, 'remote', 'set-url', 'origin', address)
  git(folder, 'config', `url.${remote.replaceAll('\\', '/')}.insteadOf`, address)
  const from = git(theirs, 'rev-parse', 'main')
  git(theirs, 'switch', '-qc', 'stores')
  commit(theirs, 'src/stores.js', 'export const stores = 1\n', 'Pick up in a store')
  git(theirs, 'push', '-q', remote, `HEAD:refs/pull/${number}/head`)
  const pull = { name, number, step, theirs, remote, from, head: git(theirs, 'rev-parse', 'HEAD') }
  // Meanwhile, others go on.
  git(theirs, 'switch', '-q', 'main')
  commit(theirs, 'src/other.js', 'export const other = 1\n', 'Something else')
  git(theirs, 'push', '-q', remote, 'main')
  pulls.push({ ...pull, base: git(theirs, 'rev-parse', 'main') })
}

/** What GitHub says from now on. */
function sayWhatWaits() {
  const at = '2026-01-05T10:00:00Z'
  const body = ['For our stores.', '', '<!-- monorepofy: related pull requests -->', 'Part of **Pick up an order in a store**. Merge in this order:', '', ...pulls.map(({ name, number, step }) => `${step}. example/${name}#${number}`), '<!-- /monorepofy -->'].join('\n')
  const nodes = pulls.map(({ name, number, head, base }) => ({
    number, title: `Stores in ${name}`, url: `https://github.com/example/${name}/pull/${number}`, state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', mergeStateStatus: 'BLOCKED', reviewDecision: 'REVIEW_REQUIRED', viewerDidAuthor: false,
    baseRefName: 'main', baseRefOid: base, baseRef: { target: { oid: base } }, headRefName: 'stores', headRefOid: head, headRepository: { nameWithOwner: `ana/${name}` }, additions: 1, deletions: 0, changedFiles: 1,
    createdAt: at, mergedAt: null, closedAt: null, updatedAt: at, mergeCommit: null, statusCheckRollup: { state: 'SUCCESS', contexts: { nodes: [] } },
    body, author: { login: 'ana' }, repository: { nameWithOwner: `example/${name}` }, viewerLatestReview: null, timelineItems: { nodes: [{ id: `request-${number}`, createdAt: at, actor: { login: 'ana' }, requestedReviewer: { login: 'marta' } }] }
  }))
  // It's never there half.
  writeFileSync(`${waiting}.new`, JSON.stringify(nodes))
  renameSync(`${waiting}.new`, waiting)
}

/** What somebody can see of a repository: its branches and tags, and what was fetched last. */
const seenIn = (name) => [git(join(shop, name), 'for-each-ref'), ...['FETCH_HEAD', 'config'].map((file) => join(shop, name, '.git', file)).map((path) => existsSync(path) && readFileSync(path, 'utf8'))]

/** Chooses from a list of the panel with the keyboard. */
async function choose(label, option) {
  const open = (wanted) => {
    const named = [...document.querySelectorAll('select, [role="combobox"], button[aria-haspopup="listbox"]')].find((item) => [item.getAttribute('aria-label'), ...[...(item.labels ?? [])].map(({ textContent }) => textContent), document.getElementById(item.getAttribute('aria-labelledby'))?.textContent].some((text) => text?.trim() === wanted))
    if (!named || named.disabled) return false
    named.focus()
    if (named.tagName !== 'SELECT') named.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    return true
  }
  await window.waitFor(open, label)
  await window.waitFor((name, wanted) => {
    const list = [...document.querySelectorAll('select')].find((item) => [item.getAttribute('aria-label'), ...[...item.labels].map(({ textContent }) => textContent)].some((text) => text?.trim() === name))
    if (list) {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(list, [...list.options].find(({ textContent }) => textContent.trim() === wanted)?.value)
      list.dispatchEvent(new Event('change', { bubbles: true }))
      return true
    }
    const found = [...document.querySelectorAll('[role="option"]')].find(({ textContent }) => textContent.trim() === wanted)
    if (!found) return false
    found.focus()
    found.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    return true
  }, label, option).catch(async (error) => {
    throw new Error(`${error.message}\n${await window.run(() => document.body.innerText)}`)
  })
}

test('somebody hears once that a change waits for them, while the panel is closed', async () => {
  // Orca can start the plugin with another temporary folder.
  for (const folder of new Set([tmpdir(), process.platform === 'win32' ? tmpdir() : '/tmp'])) writeFileSync(join(folder, 'api.js'), `require(${JSON.stringify(join(plugin, 'demo/git-hub.cjs'))})(${JSON.stringify(waiting)})`)
  openPull('api', 7, 1)
  openPull('web', 8, 2)
  sayWhatWaits()
  // Orca asks again after it was off.
  const { approvalFingerprint } = ask('plugin', 'enable', 'local.monorepofy').error.data
  orca('plugin', 'enable', 'local.monorepofy', '--approve', approvalFingerprint)
  // Nobody opened the panel or asked for anything.
  await sees('1 to review')
  assert.equal(await window.run(() => document.body.textContent.includes('Waiting for your review')), false)
  for (let i = 0; i < 90 && !existsSync(join(homedir(), '.monorepofy/reviews.json')); i++) await sleep(1000)
  const { told } = saved()
  assert.deepEqual(told.map(([id]) => id).sort(), ['request-7', 'request-8'])
  assert.equal(new Set(told.map(([, at]) => at)).size, 1, 'both are in one notification')
  assert.doesNotMatch(JSON.stringify(orca('plugin', 'logs', 'local.monorepofy')), /showed no notification/)
  await press('1 to review')
  await sees('Waiting for your review')
  await sees('Pick up an order in a store')
  await sees('2. web')
  shot('reviews.png', '--panel', 'changes', '--width', '400')
})

test('one press has the chosen agent review all of it, with the chosen effort', async () => {
  const asked = await standInForCodex()
  const before = pulls.map(({ name }) => seenIn(name))
  const others = terminalsIn(task)
  await press('Look again')
  await press('Change', { isAll: true })
  await choose('Agent', 'Codex')
  await choose('Effort', 'High')
  shot('choosing.png', '--panel', 'changes', '--width', '400')
  await press('Done')
  await sees('Codex reviews, with the effort “High”')
  await press('Review with Codex')
  // Orca waits until the agent looks ready, and that can take a minute.
  await sees('Codex started a review').catch(() => sees('Codex started a review')).catch(() => sees('Codex started a review')).catch(() => sees('Codex started a review'))
  assert.doesNotMatch(await window.run(() => document.body.innerText), /whether it knows what to do/)
  const text = await readOnce(asked, 'When I tell you to')
  shot('after-a-review-started.png', '--window')
  const [folder, ...typed] = text.split(/\r\n?|\n/)
  assert.equal(realpathSync.native(folder), realpathSync.native(task))
  assert.match(text, /effort\W+high/i)
  for (const { step, name, number, from, head } of pulls) assert.ok(typed.some((line) => line.startsWith(`- Step ${step}: ${name}: #${number} `) && line.includes(`${from}..${head}`)), text)
  for (const { name, head } of pulls) assert.equal(git(join(shop, name), 'show', `${head}:src/stores.js`), 'export const stores = 1')
  assert.deepEqual(pulls.map(({ name }) => seenIn(name)), before, 'nobody sees that these commits are here')
  assert.equal(terminalsIn(task).length, others.length + 1)
})

test('it says what is new after that, and starts nothing when it cannot get that', async () => {
  const [api] = pulls
  const others = terminalsIn(task)
  // GitHub knows about a commit that nobody can get.
  pulls[0] = { ...api, head: 'a'.repeat(40) }
  sayWhatWaits()
  await press('Look again')
  await sees('api changed since then.')
  await press('Review again with Codex')
  await sees('Nothing was started.')
  shot('review-that-failed.png', '--panel', 'changes', '--width', '400')
  assert.deepEqual(terminalsIn(task), others)
  pulls[0] = api
  sayWhatWaits()
})

test('it remembers all of that when Orca starts it again, and stays quiet', async () => {
  const { told, started } = saved()
  orca('plugin', 'restart', 'local.monorepofy')
  request('look')
  // Longer than it waits before it says something.
  await sleep(75_000)
  assert.deepEqual(saved(), { told, started })
  assert.equal(request('look').reviews.changes[0].review.agent, 'Codex')
})

// ---- Repositories that are projects of their own -------------------------------------------------

const market = join(root, 'market')
const inMarket = ['api', 'docs', 'web'].map((name) => join(market, name))
/** Waits until the panel shows the project from one of its repositories. */
const lookFrom = (name) => lookUntil(({ group, project }) => group?.isTogether && group.mine === name && project.repos === inMarket.length, `all of them from ${name}`)

test('repositories that are projects of their own are one project when they are in a group', async (t) => {
  mkdirSync(market)
  for (const name of ['api', 'docs', 'web']) git(market, 'clone', '-q', join(root, 'remotes', name))
  const { importedCount } = await window.run((parentPath, projectPaths) => window.api.projectGroups.importNested({ parentPath, projectPaths, groupName: 'Market', mode: 'group' }), market, inMarket)
  assert.equal(importedCount, 3)
  const groups = (await projectsInOrca()).filter(({ isGroup }) => isGroup)
  assert.deepEqual(groups.map(({ folder, members }) => [folder, members.map((member) => member.folder).sort()]), [[market, inMarket]])

  // Orca makes a workspace of only one repository at a time. The same name makes it one change.
  const [api, web] = ['api', 'web'].map((name) => orca('worktree', 'create', '--repo', `path:${join(market, name)}`, '--name', 'gift-cards', '--no-parent', ...(name === 'api' ? ['--activate'] : [])).worktree.path).map((folder) => realpathSync.native(folder))
  assert.deepEqual((await lookFrom('api')).leftOut, [])
  commit(api, 'src/gifts.js', 'export const route = 1\n', 'Take gift cards')
  commit(web, 'src/gifts.js', 'export const field = 1\n', 'Ask for a gift card')
  const { child, send, call } = startAgent(api)
  t.after(() => child.kill())
  const { result } = await send('initialize', { protocolVersion: '2025-11-25' })
  assert.match(result.instructions, /^This repository, api, is one of 3 Git repositories that belong together\. The others are docs, web/)
  assert.ok(result.instructions.includes(web), result.instructions)
  const answer = await call('describe_change', { title: 'Pay with a gift card', why: 'People get them as a present.', repositories: [{ name: 'api', what: 'Takes them' }, { name: 'web', what: 'Asks for them', after: ['api'] }] })
  child.stdin.end()
  assert.match(answer, /^Saved\./)
  await lookUntil(({ changes: [first] }) => first.way === 'api → web', 'the change in both')
  openPanel()
  await pressTab('Changes')
  await sees('Pay with a gift card')
  shot('group.png', '--panel', 'changes', '--width', '400')
  await press('Pay with a gift card')
  await sees('Repositories, in merge order')
  shot('group-change.png', '--panel', 'changes', '--width', '400')
})

test('the buttons are for all of a group, and the others are one press away', async () => {
  const theirs = join(root, 'first', 'docs')
  commit(theirs, 'gifts.md', 'Gifts\n', 'Say how gift cards work')
  git(theirs, 'push', '-q', join(root, 'remotes', 'docs'), 'main')
  await pressTab('Repositories')
  await sees('These buttons are for every repository below, not only for api.')
  await press('Fetch all 3')
  await sees('1 to pull')
  await press('Pull all 3')
  await sees('1 updated')
  assert.equal(git(join(market, 'docs'), 'rev-parse', 'HEAD'), git(theirs, 'rev-parse', 'HEAD'))
  shot('group-repositories.png', '--panel', 'changes', '--width', '400')
  await press('web')
  await pressUntil(() => press('Open workspace'), () => lookFrom('web'))
  // What somebody started in one of them is what all of them show.
  assert.match(request('look').job.title, /^1 updated/)
})

test('when a group can be anything, it asks, and remembers the answer', async () => {
  const notes = join(market, 'notes')
  mkdirSync(notes)
  git(notes, 'init', '-qb', 'main')
  commit(notes, 'a.md', 'x\n', 'Start')
  orca('repo', 'add', '--path', notes)
  request('look', { isRefresh: true })
  await sees('Do these belong together?')
  await sees('Keep them separate')
  shot('group-question.png', '--panel', 'changes', '--width', '400')
  await press('Show them together')
  await lookFrom('web')
  await pressTab('Repositories')
  await sees('Pull all 3')
  // It's as easy to take back, and to say again.
  await press('Show separately')
  await sees('You chose to keep web, api and docs separate.')
  shot('group-separate.png', '--panel', 'changes', '--width', '400')
  await press('Show them together')
  await sees('Pull all 3')
})
