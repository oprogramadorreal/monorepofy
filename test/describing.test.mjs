import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'
import { descriptionsFor } from '../src/descriptions.mjs'
import { startServer } from './agents.mjs'
import { commit, manyRepos, newTask, write } from './helpers.mjs'

test('an agent describes its change, and reads what is left to do', async () => {
  const folder = manyRepos('api', 'docs', 'web')
  const root = newTask(folder, 'stores', ['api', 'docs', 'web'])
  const { send, call } = startServer(root, { 'example/api': [], 'example/docs': [], 'example/web': [] })
  const { result } = await send('initialize', { protocolVersion: '2025-11-25', clientInfo: { name: 'claude-code' } })
  assert.match(result.instructions, /already on the branch stores, which Orca made for this task\. Stay on it\./)
  assert.match(await call('changes'), /## In this workspace\n### stores\nNext: Nothing changed yet\.\nNothing changed in api, docs and web\./)

  commit(join(root, 'api'), { 'stores.js': 'x\n' }, 'Answer on /stores')
  write(join(root, 'web'), 'stores.js', 'x\n')
  write(join(root, 'docs'), 'stores.md', 'x\n')
  // Orca says which chat it's in, but not to every agent.
  process.env.ORCA_AGENT_SESSION_ID = 'chat-1'
  const answer = await call('describe_change', { title: 'Call sellers stores', repositories: [{ name: './api/', what: 'Answers on /stores' }, { name: 'web', what: 'Says store on every page', after: ['api'] }] })
  assert.match(answer, /^Saved\./)
  assert.deepEqual(descriptionsFor(folder).map(({ by, chats }) => [by, chats.map(({ id }) => id)]), [['Claude', ['chat-1']]])
  assert.match(answer, /### Call sellers stores \(Claude\)/)
  assert.match(answer, /1\. api, on stores: Answers on \/stores\n {3}1 file \(\+1 −0\), 1 commit\./)
  assert.match(answer, /2\. web, on stores: Says store on every page[^]*Waits for api\.\n {3}Not committed: stores\.js/)
  assert.match(answer, /docs has changes too, and nobody said what for\./)
  assert.match(await call('changes'), /Next: Commit what's left in docs and web\. 2 files aren't in a commit yet\./)
  assert.deepEqual(await call('describe_change', { repositories: [{ name: 'app', what: 'x' }] }), { error: 'There\'s no repository "app" here. There are: api, docs, web' })
  assert.match((await call('describe_change', { repositories: 'api' })).error, /has to be a list/)
  assert.match((await call('describe_change', { repositories: [null] })).error, /no repository ""/)
})
