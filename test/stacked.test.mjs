// A pull request can go into the branch of another one. Its work is only where everybody gets it once that one is
// merged too, and until then nothing may look done.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'
import { describe } from '../src/descriptions.mjs'
import { commit, git, manyRepos, openSession, pull, push } from './helpers.mjs'
import { nextOf, notesOf, viewOf } from '../src/view.mjs'

/** GitHub as it is: it only says something about the branches in the question. `commits` are the ones of each pull request, by its number. */
function gitHubWith(pulls, { mainBranch, fails = () => false, commits = {} } = {}) {
  const asked = []
  const ask = async (wanted) => {
    asked.push(...wanted.map(({ slug, branches }) => `${slug}: ${branches.join(' ')}`))
    if (fails(asked.length)) return { repos: new Map(), missing: [], problem: "GitHub didn't answer in time." }
    const of = ({ slug, branches }) => pulls.filter(({ repo, branch }) => repo === slug && branches.includes(branch))
    return { repos: new Map(wanted.map((item) => [item.slug, { name: item.slug, visibility: 'private', mainBranch, pulls: of(item) }])), missing: [], problem: null }
  }
  return { asked, ask, askCommits: async (some) => some.map(({ number }) => commits[number] ?? null) }
}

/** Two repositories. In api, login-ui starts from login, and only that one is here. */
function newStack() {
  const folder = manyRepos('api', 'web')
  const api = join(folder, 'api')
  const main = git(api, 'rev-parse', 'main')
  git(api, 'switch', '-qc', 'login')
  const login = commit(api, { 'login.js': 'x\n' })
  push(api, 'login')
  git(api, 'switch', '-qc', 'login-ui')
  const ui = commit(api, { 'ui.js': 'x\n' })
  push(api, 'login-ui')
  git(api, 'branch', '-qD', 'login')
  const web = join(folder, 'web')
  return {
    folder, api, web, main, login, ui,
    top: (more) => pull({ number: 2, branch: 'login-ui', into: 'login', head: ui, baseHead: login, ...more }),
    lower: (more) => pull({ number: 1, branch: 'login', head: login, baseHead: main, isOwn: false, ...more })
  }
}
/** The commit that each merge made in the other branch. Nobody fetched them. */
const merges = { 2: 'a'.repeat(40), 3: 'b'.repeat(40) }
const merged = (endedAt, more) => ({ state: 'merged', endedAt, mergedAs: merges[2], ...more })

/** What the panel says about the only change: the next step, whether it's over, and what to know about api. */
async function said(folder, pulls, how) {
  const { asked, ...answers } = gitHubWith(pulls, how)
  const session = openSession(folder, {}, answers)
  await session.look()
  await session.askGitHub()
  const { found } = session
  assert.equal(found.changes.length, 1, "somebody else's pull request isn't a change of its own")
  const [change] = found.changes
  const { tone, title, text, links } = nextOf(change)
  const part = change.parts.find(({ repo }) => repo === 'api')
  const { pull: shown } = viewOf(found, { open: { id: change.id } }).detail.parts.find(({ repo }) => repo === 'api')
  return { session, asked, change, next: [tone, title, text], links: links.map(({ label }) => label), isFinished: change.isFinished, notes: notesOf(part, change.parts).map(({ text }) => text), label: `${shown.label} ${shown.tone}` }
}

test('what was merged into the branch of an open pull request waits for that one', async () => {
  const { folder, top, lower } = newStack()
  const open = await said(folder, [top(), lower()])
  assert.deepEqual(open.next, ['neutral', 'api #2 is ready to merge', 'It goes into login, not into main.'])
  assert.deepEqual(open.notes, ['Goes into login, the branch of #1', 'Checks passed'])
  // Nobody has login here, so that's a second question.
  assert.deepEqual(open.asked, ['example/api: login-ui main', 'example/web: main', 'example/api: login'])

  const over = await said(folder, [top(merged(5000)), lower()])
  assert.deepEqual([over.next, over.links, over.isFinished], [['neutral', 'api #2 is only in login', 'api #1 has to be merged too.'], ['api #1'], false])
  assert.deepEqual([over.notes, over.label], [['Only in login until #1 is merged too'], 'Merged neutral'])
})

test('and it is done when that one was merged after it, and had all of it', async () => {
  const { folder, login, top, lower } = newStack()
  const pulls = [top(merged(5000)), lower(merged(6000))]
  const done = await said(folder, pulls, { commits: { 1: [login, merges[2]] } })
  assert.deepEqual([done.next, done.isFinished, done.notes, done.label], [['success', 'Merged', ''], true, [], 'Merged success'])
  // Somebody wrote login again, or made a new one with that name. GitHub doesn't say it when the list is too long.
  for (const commits of [{ 1: [login] }, {}]) {
    const unsure = await said(folder, pulls, { commits })
    assert.deepEqual([unsure.next, unsure.isFinished], [['neutral', 'Merged', 'It went into login, not into main.'], true])
  }
})

test('what came too late needs another pull request', async () => {
  const { folder, top, lower } = newStack()
  const late = await said(folder, [top(merged(5000)), lower(merged(4000))])
  assert.deepEqual([late.next, late.links, late.isFinished], [['neutral', 'api #2 is only in login', 'api #1 was merged before that, so it needs another pull request.'], ['api #2'], false])
  assert.deepEqual(late.notes, ['Only in login, and #1 from there was merged before that'])
  const closed = await said(folder, [top(merged(5000)), lower({ state: 'closed', endedAt: 6000 })])
  assert.deepEqual(closed.next, ['neutral', 'api #2 is only in login', 'api #1 was closed, so it needs another pull request.'])
  // There's a new one from the same branch, and that has it.
  const again = await said(folder, [top(merged(5000)), lower(merged(4000)), lower({ number: 3 })])
  assert.deepEqual(again.next, ['neutral', 'api #2 is only in login', 'api #3 has to be merged too.'])
})

test('nobody should merge into a branch that is done', async () => {
  const { folder, top, lower } = newStack()
  const dead = await said(folder, [top(), lower(merged(4000))])
  assert.deepEqual([dead.next, dead.links], [['warning', 'Change where api #2 goes', 'It goes into login, and api #1 from there was merged already. On its page, choose main instead.'], ['api #2']])
  assert.deepEqual(dead.notes, ['Goes into login, and #1 from there was merged already', 'Checks passed'])
  // Some teams collect their work in a branch, and merge it again and again.
  const again = await said(folder, [top({ createdAt: 5000 }), lower(merged(4000))])
  assert.deepEqual(again.next, ['neutral', 'api #2 is ready to merge', 'It goes into login, not into main.'])
})

test('follows a whole chain, and never in circles', async () => {
  const { folder, top } = newStack()
  const middle = (more) => pull({ number: 3, branch: 'login', into: 'accounts', ...more })
  const lowest = (more) => pull({ number: 4, branch: 'accounts', ...more })
  const chain = (...pulls) => said(folder, [top(merged(5000)), ...pulls], { commits: { 3: [merges[2]], 4: [merges[2], merges[3]] } })
  const second = merged(6000, { mergedAs: merges[3] })
  const waiting = await chain(middle(second), lowest())
  assert.deepEqual(waiting.next, ['neutral', 'api #2 is only in accounts', 'api #4 has to be merged too.'])
  assert.deepEqual(waiting.asked.slice(2), ['example/api: login', 'example/api: accounts'])
  assert.deepEqual((await chain(middle(second), lowest(merged(7000)))).next, ['success', 'Merged', ''])
  assert.deepEqual((await chain(middle(), lowest())).next, ['neutral', 'api #2 is only in login', 'api #3 has to be merged too.'])
  // One goes back to where the other one came from. For GitHub, both can have been at the same time.
  const back = (at) => chain(middle(second), lowest({ into: 'login', ...merged(at, { mergedAs: merges[2] }) }))
  assert.deepEqual((await back(7000)).next, ['neutral', 'api #2 is only in login', 'api #3 was merged before that, so it needs another pull request.'])
  assert.deepEqual((await back(6000)).next, ['neutral', 'Merged', 'It went into login, not into main.'])
})

test("when nobody can tell whether it got further, it doesn't look like it", async () => {
  const { folder, api, top, ui } = newStack()
  const unknown = await said(folder, [top(merged(5000))])
  assert.deepEqual([unknown.next, unknown.isFinished], [['neutral', 'Merged', 'It went into login, not into main.'], true])
  assert.deepEqual(unknown.notes, ['Merged into login, not into main'])
  assert.deepEqual((await said(folder, [top()])).next, ['neutral', 'api #2 is ready to merge', 'It goes into login, not into main.'])
  // A develop that only this computer has, or somebody's own copy, is nothing that anybody else gets.
  git(api, 'branch', '-q', 'develop', ui)
  assert.deepEqual((await said(folder, [top(merged(5000))])).next[0], 'neutral')
  git(api, 'remote', 'add', 'me', 'https://github.com/me/api.git')
  git(api, 'update-ref', 'refs/remotes/me/main', ui)
  assert.deepEqual((await said(folder, [top(merged(5000))])).next[0], 'neutral')
  // Somebody merged login by hand, and Git can see that.
  git(api, 'update-ref', 'refs/remotes/origin/main', ui)
  assert.deepEqual((await said(folder, [top(merged(5000))])).next, ['success', 'Merged', ''])
})

test('Git also finds what was squashed on the way', async () => {
  const { folder, api, login, top, lower } = newStack()
  git(api, 'switch', '-q', '--detach', login)
  const mergedAs = commit(api, { 'ui.js': 'x\n' }, 'Show the login (#2)')
  const head = commit(api, { 'more.js': 'x\n' })
  git(api, 'switch', '-q', 'login-ui')
  const after = async (...pulls) => (await said(folder, [top(merged(5000, { mergedAs })), ...pulls])).next.slice(0, 2)
  assert.deepEqual(await after(lower(merged(4000))), ['neutral', 'api #2 is only in login'])
  // It's in the one that was merged later. Without its commits, nobody here could tell.
  assert.deepEqual(await after(lower(merged(6000, { head }))), ['success', 'Merged'])
  assert.deepEqual(await after(lower(merged(6000, { head: login }))), ['neutral', 'Merged'])
  git(api, 'update-ref', 'refs/remotes/origin/main', mergedAs)
  assert.deepEqual(await after(lower(merged(4000))), ['success', 'Merged'])
})

test('only the main branch and the ones that everybody shares are where work belongs, whatever else is in a name', async () => {
  const { folder, top, lower } = newStack()
  const shared = await said(folder, [top({ into: 'develop', ...merged(5000) })])
  assert.deepEqual([shared.next, shared.asked.length], [['success', 'Merged', ''], 2])
  // GitHub knows which one it is, whatever this computer thinks.
  assert.deepEqual((await said(folder, [top({ into: 'next', ...merged(5000) })], { mainBranch: 'next' })).next, ['success', 'Merged', ''])
  const versions = ['release/2.0', 'releases/2026-12', 'release-2.0-rc1', '2.x', 'v3']
  for (const into of [...versions, '12345', 'release/stock', 'release-notes', 'v3-login', 'login/2.0']) {
    const [mine, theirs] = [top({ into, ...merged(5000) }), (more) => lower({ branch: into, ...more })]
    const nextWith = async (...pulls) => (await said(folder, [mine, ...pulls], { commits: { 1: [merges[2]] } })).next
    const alone = await said(folder, [mine])
    assert.deepEqual([alone.next, alone.isFinished, alone.asked.at(-1)], [['neutral', 'Merged', `It went into ${into}, not into main.`], true, `example/api: ${into}`])
    assert.deepEqual(await nextWith(theirs()), ['neutral', `api #2 is only in ${into}`, 'api #1 has to be merged too.'])
    assert.deepEqual(await nextWith(theirs(merged(6000))), ['success', 'Merged', ''], into)
    // A release can go into the main one again and again, so nobody has to do anything about it now.
    const late = versions.includes(into) ? ['neutral', 'Merged', `It went into ${into}, not into main.`] : ['neutral', `api #2 is only in ${into}`, 'api #1 was merged before that, so it needs another pull request.']
    assert.deepEqual(await nextWith(theirs(merged(4000))), late)
    const { next: [, title] } = await said(folder, [top({ into }), theirs(merged(4000))])
    assert.equal(title, versions.includes(into) ? 'api #2 is ready to merge' : 'Change where api #2 goes')
  }
})

test('what waits for something waits until that is all the way in', async () => {
  const { folder, web, top, lower } = newStack()
  git(web, 'switch', '-qc', 'login-ui')
  const head = commit(web, { 'form.js': 'x\n' })
  push(web, 'login-ui')
  await describe({ title: 'Show the login', repositories: [{ name: 'api', what: 'The page' }, { name: 'web', what: 'The form', after: ['api'] }] }, { folder, task: null, by: 'Claude', checkouts: new Map(['api', 'web'].map((name) => [name, { branch: 'login-ui', isLoose: false }])) })
  const form = (more) => pull({ number: 7, branch: 'login-ui', head, baseHead: git(web, 'rev-parse', 'main'), repo: 'example/web', from: 'example/web', ...more })
  const nextWith = async (...pulls) => (await said(folder, pulls, { commits: { 1: [merges[2]] } })).next
  assert.deepEqual(await nextWith(top(), lower(), form()), ['neutral', 'Merge api #2 first', 'web waits for it. api goes into login, not into main.'])
  assert.deepEqual(await nextWith(top(merged(5000)), lower(), form()), ['neutral', 'api #2 is only in login', 'api #1 has to be merged too.'])
  assert.deepEqual(await nextWith(top(merged(5000)), lower(merged(6000)), form()), ['success', 'Merge web #7 now', "It's the last step."])
  assert.deepEqual(await nextWith(top(merged(5000)), form()), ['neutral', 'Merge web #7 now', "It's the last step. api went into login, not into main."])
  assert.deepEqual(await nextWith(top(merged(5000)), lower(), form(merged(6000))), ['warning', 'web was merged too soon', "It needs api, which isn't in yet."])
})

test('without a second answer, what GitHub said before still counts', async () => {
  const { folder, top, lower } = newStack()
  let isDown = false
  const { asked: _, ...answers } = gitHubWith([top(merged(5000)), lower()], { fails: (count) => isDown && count > 5 })
  const session = openSession(folder, {}, answers)
  await session.look()
  const now = Date.now()
  await session.askGitHub({ now })
  const nextNow = () => nextOf(session.found.changes[0]).title
  assert.equal(nextNow(), 'api #2 is only in login')
  isDown = true
  await session.askGitHub({ now: now + 100_000 })
  assert.equal(nextNow(), 'api #2 is only in login')
})
