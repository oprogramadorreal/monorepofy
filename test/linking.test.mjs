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

test('after its server was started again, an agent still gets the texts for what it described last', async () => {
  const folder = manyRepos('api', 'docs', 'shop', 'web')
  const pulls = {}
  for (const [branch, names] of Object.entries({ ship: ['api', 'web'], guides: ['docs', 'shop'] })) for (const name of names) {
    const repo = join(folder, name)
    git(repo, 'switch', '-qc', branch)
    const head = commit(repo, { 'x.js': 'x\n' })
    push(repo, branch)
    pulls[`example/${name}`] = [pull({ branch, head, baseHead: git(repo, 'rev-parse', 'main'), from: `example/${name}`, url: `https://github.com/example/${name}/pull/1` })]
  }
  const agent = (chat) => {
    const { call } = startServer(folder, pulls)
    return (...asked) => {
      process.env.ORCA_AGENT_SESSION_ID = chat
      return call(...asked)
    }
  }
  const all = (names) => names.map((name) => ({ name, what: 'x' }))
  const [one, two] = [agent('chat-1'), agent('chat-2')]
  await one('describe_change', { title: 'Release', repositories: all(['api', 'web']) })
  await one('describe_change', { title: 'Guides', repositories: all(['docs', 'shop']) })
  // Somebody else goes on with the first one.
  await two('describe_change', { title: 'Release 2', repositories: all(['api', 'web']) })
  for (const same of [one, agent('chat-1')]) assert.match(await same('related_pull_requests'), /^These texts are for “Guides”\./)
  for (const other of [two, agent('chat-2')]) assert.match(await other('related_pull_requests'), /^These texts are for “Release 2”\./)
  delete process.env.ORCA_AGENT_SESSION_ID
})

test("an agent only gets the texts for its own change, whoever else works in the same folder", async () => {
  const folder = manyRepos('api', 'checkout', 'orders', 'web')
  const pulls = {}
  const open = (name, branch, more = {}) => {
    const repo = join(folder, name)
    git(repo, 'switch', '-qc', branch)
    const head = commit(repo, { [`${branch}.js`]: 'x\n' })
    push(repo, branch)
    const number = Object.values(pulls).flat().length + 1
    const list = (pulls[`example/${name}`] ??= [])
    list.push(pull({ number, branch, head, baseHead: git(repo, 'rev-parse', 'main'), from: `example/${name}`, url: `https://github.com/example/${name}/pull/${number}`, ...more }))
  }
  for (const [name, branch, more] of [['api', 'sign-in'], ['web', 'sign-in', { isOwn: false }], ['orders', 'shopping'], ['checkout', 'shopping']]) open(name, branch, more)
  // Orca starts a server for each chat, and says which one it is.
  const agent = (chat) => {
    const { call } = startServer(folder, pulls)
    return (...asked) => {
      process.env.ORCA_AGENT_SESSION_ID = chat
      return call(...asked)
    }
  }
  const its = (answer) => [...(answer.error ?? answer).matchAll(/^## https:\/\/github\.com\/example\/(\S+)\/pull/gm)].map(([, name]) => name)
  const all = (names) => names.map((name) => ({ name, what: 'x' }))
  const [one, two, three] = ['chat-1', 'chat-2', 'chat-3'].map(agent)
  await one('describe_change', { title: 'Sign in', repositories: all(['api', 'web']) })
  // This one could only be another agent's.
  assert.match((await two('related_pull_requests')).error, /You didn't describe a change yet\. “Sign in” \(api and web\) is from another chat\./)
  await two('describe_change', { title: 'Shopping', repositories: all(['orders', 'checkout']) })
  const [first, second] = [await one('related_pull_requests'), await two('related_pull_requests')]
  assert.deepEqual([its(first), its(second)], [['api', 'web'], ['checkout', 'orders']])
  assert.match(first, /^These texts are for “Sign in”\./)
  // Only the person can say whether somebody else's pull request gets another description.
  assert.match(first, /## https:\/\/github\.com\/example\/web\/pull\/2\nSomebody else opened this one\. Only change it if the person wants that\.\n<!--/)
  assert.doesNotMatch(second, /Somebody else/)

  // The same chat, after its server was started again.
  assert.deepEqual(its(await agent('chat-1')('related_pull_requests')), ['api', 'web'])
  // Somebody who described nothing has to say which one it is.
  const { error } = await three('related_pull_requests')
  assert.match(error, /You didn't describe a change yet, and there are several here: “Shopping” \(checkout and orders\), “Sign in” \(api and web\)\. Call this again with the title of yours in "change"\./)
  assert.deepEqual(its(await three('related_pull_requests', { change: ' sign IN ' })), ['api', 'web'])
  assert.match((await three('related_pull_requests', { change: 'Something else' })).error, /There's no change called “Something else” here\. There are: “Shopping”/)
  assert.match((await three('related_pull_requests', { change: 7 })).error, /"change" has to be a title/)

  // Two can have the same name. And what an agent described last is what it works on.
  git(join(folder, 'api'), 'switch', '-q', 'main')
  git(join(folder, 'web'), 'switch', '-q', 'main')
  open('api', 'passkeys')
  open('web', 'passkeys')
  await one('describe_change', { title: 'Sign in', repositories: all(['api', 'web']) })
  assert.match(await one('related_pull_requests'), /api#5 \(this one\)\n- example\/web#6/)
  const both = (await three('related_pull_requests', { change: 'Sign in' })).error
  const [, id] = both.match(/“Sign in” \(api and web, on sign-in, ID (\S+)\)/)
  assert.match(await three('related_pull_requests', { change: id }), /api#1 \(this one\)\n- example\/web#2/)

  // Orca doesn't tell every agent which chat it's in. Then nobody knows whose change it is.
  delete process.env.ORCA_AGENT_SESSION_ID
  const elsewhere = manyRepos('api', 'web')
  const [agentOne, agentTwo] = [startServer(elsewhere, pulls), startServer(elsewhere, pulls)]
  for (const name of ['api', 'web']) git(join(elsewhere, name), 'switch', '-qc', 'sign-in')
  await agentOne.call('describe_change', { title: 'Sign in', repositories: all(['api', 'web']) })
  assert.match((await agentTwo.call('related_pull_requests')).error, /You didn't describe a change yet\. “Sign in” \(api and web\) can be from another agent\. If you work on that one, call this again with its title in "change"\./)
  assert.match((await agentOne.call('related_pull_requests')).error, /There's nothing to link in “Sign in” yet/)

  // When its own work is gone, somebody else's isn't the next best thing.
  for (const name of ['orders', 'checkout']) {
    git(join(folder, name), 'switch', '-q', 'main')
    git(join(folder, name), 'branch', '-qD', 'shopping')
    git(join(folder, name), 'update-ref', '-d', 'refs/remotes/origin/shopping')
    pulls[`example/${name}`] = []
  }
  assert.match((await two('related_pull_requests')).error, /There's nothing left of “Shopping”/)
})
