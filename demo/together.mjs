// Tries this plugin together with the real Adversarial Collab. Its own code starts a task in one of Orca's
// task folders and reviews it, and only the chats are stand-ins. CONTRIBUTING.md says how to run it.
import assert from 'node:assert/strict'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { viewOf } from '../src/view.mjs'

const [, , collab] = process.argv
if (!collab) throw new Error('Say where Adversarial Collab is, for example: node demo/together.mjs ../adversarial-collab')
const its = (file) => import(pathToFileURL(resolve(collab, file)).href)
const { approve, block, fakeOrca } = await its('test/helpers.mjs')
const [{ startRun }, { review }] = [await its('src/start.mjs'), await its('src/review.mjs')]
// Both have a home folder for their tests, and from here on they share this one.
const { commit, newFolder, newRepo, newTask, openSession, write } = await import('../test/helpers.mjs')

const NAMES = ['api', 'docs', 'web']

/** A new task in a folder with three repositories. `see` is what the panel shows there, or in the original folder. */
async function start(task, branch, more = {}) {
  const shop = newFolder('shop')
  for (const name of NAMES) newRepo(join(shop, name), { url: '' })
  const workspace = newTask(shop, branch, NAMES)
  const sessions = { task: openSession(workspace), shop: openSession(shop) }
  const see = async (where = 'task') => {
    const { changes } = viewOf(await sessions[where].look())
    assert.equal(changes.length, 1)
    const [{ title, repos, next, approval, isHere }] = changes
    assert.deepEqual([title, isHere], [task, where === 'task'])
    return { repos, next: `${next.title}. ${next.text}`, approval: approval && `${approval.title}. ${approval.text}` }
  }
  const orca = fakeOrca()
  const at = (name) => join(workspace, name)
  const begin = async () => {
    const { id } = await startRun({ task, lead: 'claude', reviewers: 1, goal: 'pr', workspace, ...more }, { orca })
    return (...repos) => review(id, { orca, repos })
  }
  return { orca, at, see, begin }
}

test('a task, from its first file to a change after the approval', async () => {
  const { orca, at, see, begin } = await start('Let customers cancel an order', 'cancel')
  const check = await begin()
  assert.deepEqual(await see(), { repos: [], next: 'Claude is on it. Codex will review it.', approval: null })
  write(at('api'), 'cancel.js', 'one\n')
  assert.deepEqual((await see()).repos, ['api'])
  commit(at('api'))
  commit(at('web'), { 'button.js': 'one\n' })

  let during
  orca.answer = async (text) => {
    during = await see()
    return block(text)
  }
  assert.match(await check('api', 'web'), /^BLOCKED/)
  assert.deepEqual(during, { repos: ['api', 'web'], next: 'In review, round 1 of 3. Codex has the word.', approval: null })
  assert.equal((await see()).next, 'Review round 1 of 3 is over. Codex found something. Claude is next.')

  commit(at('web'), { 'button.js': 'two\n' })
  orca.answer = approve
  assert.match(await check('api', 'web'), /^APPROVED/)
  for (const where of ['task', 'shop']) assert.deepEqual(await see(where), { repos: ['api', 'web'], next: 'api and web have no remote. The work is only on this computer.', approval: 'Approved by Codex. Exactly as it is now.' })

  commit(at('api'), { 'cancel.js': 'two\n' })
  commit(at('docs'), { 'cancel.md': 'one\n' })
  assert.equal((await see()).approval, "Changed after the approval. Codex approved an older version of api. docs isn't part of it.")
})

test("a task where they don't agree", async () => {
  const { orca, at, see, begin } = await start('Pay the money back', 'refund')
  const check = await begin()
  orca.answer = block
  for (const text of ['one\n', 'two\n', 'three\n']) {
    commit(at('api'), { 'refund.js': text })
    await check('api')
  }
  assert.deepEqual(await see(), { repos: ['api'], next: "The agents didn't agree. They stopped after 3 rounds. The lead's tab has both sides, and you decide.", approval: null })
  // Somebody decided, and went on.
  commit(at('api'), { 'refund.js': 'four\n' })
  assert.deepEqual(await see(), { repos: ['api'], next: 'api has no remote. The work is only on this computer.', approval: "The agents didn't agree. They stopped after 3 rounds without an approval." })
})

test('a task that stays on a branch with other work', async () => {
  const { orca, at, see, begin } = await start('Make the search faster', 'faster', { goal: 'current-branch' })
  commit(at('api'), { 'before.js': 'one\n' })
  const check = await begin()
  commit(at('api'), { 'search.js': 'one\n' })
  commit(at('web'), { 'search.js': 'one\n' })
  orca.answer = approve
  assert.match(await check('api', 'web'), /^APPROVED/)
  assert.equal((await see()).approval, "Approved by Codex. What was on the branch before the task isn't part of it, in api.")
})
