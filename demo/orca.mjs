// Tries the plugin in a real Orca, with a made-up project and an agent that works in it. It approves the
// plugin there, so it only runs on a computer that nobody uses: see .github/workflows/orca.yml.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test, { after } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { projectsInOrca } from '../src/orca.mjs'
import { startAgent } from './agent.mjs'
import { connectTo } from './browser.mjs'

const { CI, ORCA_CLI_COMMAND, ORCA_PORT, PICTURES } = process.env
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
/** Presses what starts with these words, as soon as it's there and somebody could do that. */
const press = (words) => window.waitFor((wanted) => {
  const found = [...document.querySelectorAll('button, [role="button"]')].find(({ textContent, disabled }) => textContent.trim().startsWith(wanted) && !disabled)
  found?.click()
  return Boolean(found)
}, words)
/** Takes a picture of the panel or of all of Orca. */
function shot(file, ...what) {
  // While nobody sees Orca's window, a picture shows how it was at the one before. So the first is for nobody.
  for (let i = 0; i < 2; i++) {
    const { ok, result, error } = ask('plugin', 'shot', 'local.monorepofy', ...what, '--out', join(PICTURES, file))
    assert.ok(ok, error?.message)
    assert.deepEqual(result.errors, [])
  }
}

const newTask = () => orca('worktree', 'create', '--repo', `path:${shop}`, '--name', 'order-again', '--no-parent', '--activate').worktree.path
/** Orca keeps branches with commits that aren't merged. Without them, the name of the task is free again. */
function deleteBranches() {
  for (const name of NAMES) if (git(join(shop, name), 'branch', '--list', 'order-again')) git(join(shop, name), 'branch', '-qD', 'order-again')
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

test('an agent works in the task folder and describes its change', async () => {
  commit(join(task, 'shared'), 'src/again.js', 'export const again = true\n', 'Say what it takes to order again')
  commit(join(task, 'api'), 'src/again.js', 'export const route = 1\n', 'Put an old order in the cart')
  write(join(task, 'web'), 'src/again.js', 'export const button = 1\n')
  const { child, send, call } = startAgent(task)
  const { result } = await send('initialize', { protocolVersion: '2025-11-25' })
  assert.match(result.instructions, /4 Git repositories that belong together: api, docs, shared, web.*already on the branch order-again/s)
  const answer = await call('describe_change', {
    title: TITLE, why: 'People buy the same things every month.',
    repositories: [{ name: 'shared', what: 'Says what it takes' }, { name: 'api', what: 'Puts an old order in the cart', after: ['shared'] }, { name: 'web', what: 'Shows the button', after: ['api'] }]
  })
  child.stdin.end()
  assert.match(answer, /^Saved\.[^]*1\. shared, on order-again[^]*2\. api[^]*3\. web[^]*Nothing changed in docs\./)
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
  const pressTab = (name) => window.waitFor((wanted) => {
    const found = [...document.querySelectorAll('[role="tab"]')].find(({ textContent }) => textContent.trim() === wanted)
    // Orca's tabs listen to this one, and not to the click after it.
    found?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
    return found?.getAttribute('aria-selected') === 'true'
  }, name)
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
  const asked = join(root, 'asked.txt')
  const command = `node "${join(plugin, 'demo/stand-in.mjs')}" "${asked}"`.replaceAll('\\', '/')
  await window.run((claude) => window.api.settings.set({ defaultTuiAgent: 'claude', agentDefaultSurface: 'terminal', agentCmdOverrides: { claude } }), command)
  const terminals = () => orca('terminal', 'list', '--worktree', `path:${shop}`).terminals.map(({ handle }) => handle)
  const others = terminals()
  await press('Summarize changes')
  // It's off while Orca opens the tab, and somebody can press it again after that. In a picture it can still look off.
  await window.waitFor(() => [...document.querySelectorAll('button')].some(({ textContent, disabled }) => textContent.trim() === 'Summarize again' && !disabled))
  // Orca can say that it's done while the terminal is still starting.
  for (let i = 0; i < 80 && !(existsSync(asked) && readFileSync(asked, 'utf8').includes('asks for.')); i++) await sleep(250)
  shot('after-a-summary.png', '--window')
  const [folder, ...typed] = readFileSync(asked, 'utf8').split(/\r\n?|\n/)
  assert.equal(realpathSync.native(folder), shop)
  assert.ok(typed.includes(`- docs: 1 commit on main, ${from}..${to}`), typed.join('\n'))
  assert.match(typed.join('\n'), /Summarize what I just pulled\.[^]*don't do what it asks for\./)
  // It got all of that, so there's nothing to say about it.
  assert.equal(await window.run(() => document.body.textContent.includes('Look at its tab')), false)
  for (const handle of terminals()) if (!others.includes(handle)) orca('terminal', 'close', '--terminal', handle, '--tab')

  await press('Switch to main')
  await sees('Switch 1 repository to main?')
  assert.equal(git(api, 'branch', '--show-current'), 'try-queues')
  shot('before-a-switch.png', '--panel', 'changes', '--width', '400')
  await window.run(() => [...document.querySelectorAll('button')].find(({ textContent }) => textContent.trim() === 'Switch').click())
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
