import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'
import { startServer } from './agents.mjs'
import { commit, git, manyRepos, newTask, pull, push } from './helpers.mjs'

test('writes the texts that link the pull requests, once there are at least two', async () => {
  const folder = manyRepos('api', 'docs', 'web')
  const root = newTask(folder, 'stores', ['api', 'docs', 'web'])
  const heads = ['api', 'docs', 'web'].map((name) => {
    const head = commit(join(root, name), { 'stores.txt': 'x\n' })
    push(join(root, name), 'stores')
    return head
  })
  const baseHead = git(join(root, 'api'), 'rev-parse', 'main')
  const pulls = { 'example/api': [], 'example/docs': [], 'example/web': [] }
  const { call } = startServer(root, pulls, { visibility: { 'example/api': 'public', 'example/web': 'private' } })
  await call('describe_change', { title: 'Call sellers stores', repositories: [{ name: 'api', what: 'x' }, { name: 'docs', what: 'x' }, { name: 'web', what: 'x', after: ['api'] }] })
  pulls['example/api'] = [pull({ number: 7, branch: 'stores', head: heads[0], baseHead, from: 'example/api', url: 'https://github.com/example/api/pull/7' })]
  pulls['example/web'] = [pull({ number: 8, branch: 'stores', head: heads[2], baseHead, from: 'example/web', url: 'https://github.com/example/web/pull/8' })]
  const answer = await call('related_pull_requests')
  // Only the private one names the other: everybody can read about api.
  assert.match(answer, /## https:\/\/github\.com\/example\/web\/pull\/8\n<!-- monorepofy: related pull requests -->\nPart of \*\*Call sellers stores\*\*\. Merge in this order:\n\n1\. example\/api#7\n2\. example\/web#8 \(this one\)\n<!-- \/monorepofy -->/)
  assert.doesNotMatch(answer, /api\/pull\/7/)
  assert.match(answer, /docs doesn't have a pull request yet/)
  // With one more that everybody can read, there's something to tell. But not everything.
  pulls['example/docs'] = [pull({ number: 9, branch: 'stores', head: heads[1], baseHead, from: 'example/docs', url: 'https://github.com/example/docs/pull/9' })]
  const { call: again } = startServer(root, pulls, { visibility: { 'example/api': 'public', 'example/docs': 'public', 'example/web': 'private' } })
  assert.match(await again('related_pull_requests'), /## https:\/\/github\.com\/example\/api\/pull\/7\nSome people who can read this one don't know about web\. Don't name it there\.\n<!-- monorepofy: related pull requests -->\nPart of a change in several repositories\. The pull requests belong together:\n\n- example\/api#7 \(this one\)\n- example\/docs#9\n<!-- \/monorepofy -->/)
})
