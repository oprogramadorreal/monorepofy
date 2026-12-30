import assert from 'node:assert/strict'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { nextInOrder } from '../src/changes.mjs'
import { allDescriptions, withNamesIn } from '../src/descriptions.mjs'
import { groupsIn, isTogether, sayAbout } from '../src/groups.mjs'
import { projectAt } from '../src/project.mjs'
import { questionFor, repositoriesOf } from '../src/rows.mjs'
import { groupView, viewOf } from '../src/view.mjs'
import { inPlace, placeFor, placesIn } from '../src/where.mjs'
import { startServer } from './agents.mjs'
import { commit, git, home, manyRepos, newFolder, newRepo, newTask, newWorktree, openSession, orcaGroup, orcaProject, remove, write } from './helpers.mjs'

const at = (folder, ...names) => names.map((name) => join(folder, name))
const checkoutsOf = ({ repos }) => Object.fromEntries(repos.map(({ name, checkout }) => [name, checkout]))
const root = process.platform === 'win32' ? 'C:\\' : '/'

test('repositories in a group belong together when they have a folder of their own', () => {
  const [code, me] = [join(root, 'work', 'code'), join(root, 'users', 'ana')]
  const all = (group, ...folders) => folders.map((folder) => ({ name: folder.split(/[\\/]/).at(-1), folder, group, isGit: true }))
  const shop = join(code, 'shop')
  const some = all('a', ...at(shop, 'web', 'api'))
  const foldersOf = (...repos) => groupsIn(repos.flat(), me).map(({ folder, strangers }) => [folder, strangers])
  assert.deepEqual(foldersOf(some, all(null, join(code, 'clock')), all('b', join(code, 'notes'))), [[shop, []]])
  // In a folder with other projects, a group can mean anything. It doesn't matter whether those are in one too.
  assert.deepEqual(foldersOf(some, all(null, join(shop, 'clock')), all('b', join(shop, 'old', 'notes'))), [[null, ['clock', 'notes']]])
  assert.deepEqual(foldersOf(some, [{ name: 'papers', folder: join(shop, 'papers'), group: null, isGit: false }]), [[null, ['papers']]])
  // The folder itself can be a project too, and what's in the group isn't a stranger.
  assert.deepEqual(foldersOf(some, [{ name: 'shop', folder: shop, group: null, isGit: false }, { name: 'papers', folder: join(shop, 'papers'), group: 'a', isGit: false }]), [[shop, []]])
  // Everything is in one of these.
  assert.deepEqual(foldersOf(all('a', ...at(me, 'api', 'web'))), [[null, []]])
  assert.deepEqual(foldersOf(all('a', join(root, 'api'), join(root, 'elsewhere', 'web'))), [[null, []]])
  // One that holds the others is a folder of their own.
  assert.deepEqual(foldersOf(all('a', shop, join(shop, 'client', 'web'))), [[shop, []]])
  // One repository is no group, and neither are folders without Git.
  assert.deepEqual(foldersOf(all('a', join(shop, 'api')), [{ name: 'papers', folder: join(shop, 'papers'), group: 'a', isGit: false }]), [])
})

test("it's the same project from every repository of a group, also from a worktree of one", async () => {
  const folder = manyRepos('api', 'docs', 'web')
  const known = orcaGroup(at(folder, 'web', 'api', 'docs'))
  newRepo(join(folder, 'old'))
  const worktree = newWorktree(join(folder, 'api'), 'login')
  for (const [opened, mine] of [[join(folder, 'api'), 'api'], [join(folder, 'web'), 'web'], [worktree, 'api']]) {
    const project = await projectAt(opened, known)
    assert.deepEqual([project.id, project.name, project.folder, project.here, project.isTask, project.isGroup, project.group.mine, project.leftOut], ['group:shop', 'shop', folder, opened, false, true, mine, ['old']])
    assert.deepEqual(checkoutsOf(project), { api: join(folder, 'api'), docs: join(folder, 'docs'), web: join(folder, 'web'), [mine]: opened })
  }
  // Somebody can delete a folder, and Orca still has it. Then the panel says that Git can't read it, as everywhere else.
  const gone = await projectAt(worktree, orcaGroup(at(folder, 'web', 'api', 'gone')))
  assert.deepEqual([gone.repos.map(({ name }) => name), gone.leftOut], [['api', 'gone', 'web'], ['docs', 'old']])
  // The folder that they're in stays what it was.
  const plain = await projectAt(folder, known)
  assert.deepEqual([plain.isGroup, plain.id, Object.keys(checkoutsOf(plain))], [false, null, ['api', 'docs', 'old', 'web']])
})

test('a repository inside of another one changes nothing about their group', async () => {
  const folder = manyRepos('api', 'web')
  newRepo(join(folder, 'api', 'vendor'))
  const known = orcaGroup(at(folder, 'api', 'web'))
  const seen = await Promise.all(at(folder, 'api', 'web').map((opened) => projectAt(opened, known)))
  assert.deepEqual(seen.map(({ id, repos }) => [id, repos.map(({ name }) => name)]), Array(2).fill(['group:shop', ['api', 'web']]))
  for (const place of ['api', 'web', 'api/.git']) {
    const { send } = startServer(join(folder, place), {}, { projects: async () => known })
    assert.match((await send('initialize', {})).result.instructions ?? '', /is one of 2 Git repositories/, place)
  }
  // Without a group that belongs together, it's what it was before.
  const unsure = await projectAt(join(folder, 'api'), orcaGroup(at(folder, 'api', 'web'), { id: 'nested', others: at(folder, 'clock') }))
  assert.deepEqual([unsure.isGroup, unsure.repos.map(({ name }) => name), unsure.group.isTogether], [false, ['api', 'vendor'], false])
  // And somebody chose this repository for another project, so the group isn't about it.
  const shop = orcaProject(folder, { members: at(folder, 'api', 'docs') })
  const chosen = await projectAt(join(folder, 'api'), [shop, ...known])
  assert.deepEqual([chosen.isGroup, chosen.group, chosen.repos.map(({ name }) => name)], [false, null, ['api', 'vendor']])
})

test('one change in a group is on the same branch in every repository, wherever that is', async () => {
  const folder = manyRepos('api', 'docs', 'web', 'lib')
  const known = orcaGroup(at(folder, 'api', 'docs', 'web', 'lib'))
  const [api, web] = ['api', 'web'].map((name) => newWorktree(join(folder, name), 'login'))
  git(join(folder, 'docs'), 'switch', '-qc', 'login')
  assert.deepEqual(checkoutsOf(await projectAt(api, known)), { api, docs: join(folder, 'docs'), lib: join(folder, 'lib'), web })
  // Everybody has the same words for the same folder, so what's about one can be found from the others.
  assert.deepEqual(checkoutsOf(await projectAt(web, known)), { api, docs: join(folder, 'docs'), lib: join(folder, 'lib'), web })
  // From a branch where everybody is, it's where Orca has them.
  assert.deepEqual(checkoutsOf(await projectAt(join(folder, 'api'), known)), Object.fromEntries(['api', 'docs', 'lib', 'web'].map((name) => [name, join(folder, name)])))
  // Another project can have one on a branch with the same name. That's its own work.
  const other = orcaProject(manyRepos('site'), { members: at(folder, 'lib') })
  newTask(folder, 'login', ['lib'], { project: other.id })
  assert.equal(checkoutsOf(await projectAt(api, [...known, other])).lib, join(folder, 'lib'))
})

test("a multi-repo project counts more than a group, and what's in a task folder never leads to one", async () => {
  const folder = manyRepos('api', 'docs', 'web')
  const known = orcaGroup(at(folder, 'api', 'docs', 'web'))
  const shop = orcaProject(folder, { members: at(folder, 'api', 'web') })
  const task = newTask(folder, 'login', ['api', 'web'], { project: shop.id })
  for (const [opened, id] of [[join(folder, 'api'), shop.id], [task, shop.id], [join(task, 'web'), shop.id], [folder, shop.id], [join(folder, 'docs'), 'group:shop']]) {
    for (const all of [[shop, ...known], [...known, shop]]) assert.equal((await projectAt(opened, all)).id, id, opened)
  }
  git(join(folder, 'docs'), 'worktree', 'add', '-qb', 'by-hand', join(task, 'docs'))
  assert.deepEqual((await projectAt(join(task, 'docs'), [shop, ...known])).repos, [])
})

test('when nobody can tell whether a group belongs together, the person can', async () => {
  const folder = manyRepos('api', 'web', 'clock')
  const [group] = orcaGroup(at(folder, 'api', 'web'), { id: 'unsure', others: at(folder, 'clock') })
  const from = (known = group) => projectAt(join(folder, 'api'), [known])
  const alone = await from()
  assert.deepEqual([alone.repos, alone.id, alone.isGroup, alone.group.isTogether, alone.group.names], [[], null, false, false, ['api', 'web']])
  assert.match(groupView(alone.group).why, /clock is in the same folder and isn't in the group, so nobody can tell\.$/)
  await sayAbout(group.id, true)
  const project = await from()
  assert.deepEqual([project.name, Object.keys(checkoutsOf(project)), project.leftOut], ['api and web', ['api', 'web'], []])
  assert.match(groupView(project.group).why, /you said that they belong together/)
  // And the other way around, also for one that has a folder of its own.
  const [own] = orcaGroup(at(folder, 'api', 'web'), { id: 'own' })
  assert.equal((await from(own)).name, 'shop')
  await sayAbout(own.id, false)
  assert.deepEqual([(await from(own)).repos, isTogether(own), isTogether(group)], [[], false, true])
  assert.deepEqual([true, false].map((isIt) => groupView({ ...alone.group, said: isIt ? null : 'apart' }).isAsked), [true, false])
  // Anybody can change that file, and then it's as if nobody said anything.
  for (const text of ['{', '[]', '{ "group:own": 1 }', 'null']) {
    write(home, '.monorepofy/groups.json', text)
    assert.deepEqual([isTogether(own), isTogether(group)], [true, false], text)
  }
})

// ---- What it looks like from one of them ---------------------------------------------------------

/** A group where api has a workspace for a change that web is in too, and lib has something of its own. */
async function newWork(more = {}) {
  const folder = manyRepos('api', 'docs', 'lib', 'web')
  const known = orcaGroup(at(folder, 'api', 'docs', 'lib', 'web'))
  const [api, web] = ['api', 'web'].map((name) => newWorktree(join(folder, name), 'login'))
  for (const work of [api, web]) commit(work, { 'login.js': 'x\n' }, 'Let people sign in')
  git(join(folder, 'lib'), 'switch', '-qc', 'clean-up')
  write(join(folder, 'lib'), 'loose.js', 'x\n')
  const session = openSession(api, {}, { projects: async () => known, ...more })
  return { folder, known, api, web, session, found: await session.look() }
}

test('sees the whole project from one repository, and says where each one is', async () => {
  const { folder, api, web, found, session } = await newWork()
  const names = new Map([[web, 'sign-in']])
  const view = viewOf(found, { names })
  assert.deepEqual([view.project.name, view.project.repos, view.group.mine], ['shop', 4, 'api'])
  const [mine, other] = view.changes
  assert.deepEqual([mine.title, mine.repos, mine.isHere, other.title, other.isHere], ['login', ['api', 'web'], true, 'clean-up', false])
  // Each repository has a Source Control of its own, and only the ones that need something are in here.
  assert.deepEqual([other.next.title, other.next.places], ["Commit what's left in lib", [{ repo: 'lib', root: join(folder, 'lib') }]])
  const { parts } = viewOf(found, { names, open: { id: mine.id } }).detail
  assert.deepEqual(parts.map(({ repo, where, root }) => [repo, where, root]), [['api', 'In this workspace', null], ['web', 'In sign-in', web]])

  const { rows, home: main, ownBranch } = repositoriesOf(found, { names })
  assert.deepEqual([main, ownBranch], ['main', 'login'])
  assert.deepEqual(Object.fromEntries(rows.map(({ repo, branch, isHome, isMine, where, root }) => [repo, [branch, isHome, isMine, where, root]])), {
    api: ['login', true, true, '', null],
    web: ['login', true, false, 'sign-in', web],
    lib: ['clean-up', false, false, '', join(folder, 'lib')],
    docs: ['main', true, false, '', join(folder, 'docs')]
  })
  // Whoever goes to one of the others sees the same project.
  assert.deepEqual([api, web, join(folder, 'lib'), folder].map((place) => session.hasPlace(place)), [true, true, true, false])
})

test('a repository of a group that a multi-repo project has too belongs to that one', async () => {
  const other = orcaProject(manyRepos('site'))
  const { folder, session } = await newWork()
  const known = [...session.known.groups, { ...other, members: [{ name: 'docs', folder: join(folder, 'docs') }] }]
  const mixed = openSession(join(folder, 'api'), {}, { projects: async () => known })
  assert.equal((await mixed.look()).project.isGroup, true)
  assert.deepEqual(['web', 'docs'].map((name) => mixed.hasPlace(join(folder, name))), [true, false])
})

test('a group and a multi-repo project in the same folder never mix up what agents say', async () => {
  const folder = manyRepos('api', 'docs', 'web')
  const shop = orcaProject(folder, { members: at(folder, 'web') })
  const known = [shop, ...orcaGroup(at(folder, 'api', 'docs'), { id: 'mixed' })]
  for (const name of ['api', 'docs', 'web']) git(join(folder, name), 'switch', '-qc', 'login')
  commit(join(folder, 'api'), { 'a.js': 'x\n' }, 'Work')
  const talk = (place, projects = known) => startServer(join(folder, place), {}, { projects: async () => projects })
  await talk('docs').call('describe_change', { title: 'Only for the group', repositories: [{ name: 'api', what: 'x' }] })
  // This one has api too.
  const both = { ...shop, members: at(folder, 'api', 'web').map((path) => ({ name: path.endsWith('api') ? 'api' : 'web', folder: path })) }
  const theirs = talk('.', [both, known[1]])
  assert.doesNotMatch(await theirs.call('changes'), /Only for the group/)
  await theirs.call('describe_change', { title: 'For the project', repositories: [{ name: 'api', what: 'y' }] })
  assert.deepEqual(allDescriptions().filter(({ project }) => project === folder).map(({ title, projectId }) => [title, projectId]).sort(), [['For the project', shop.id], ['Only for the group', 'group:mixed']])
})

test("nobody goes on with what somebody said in a group that isn't in Orca anymore", async () => {
  const folder = manyRepos('api', 'docs', 'web')
  git(join(folder, 'api'), 'switch', '-qc', 'login')
  const talk = (place, projects) => startServer(place, {}, { projects: async () => projects })
  await talk(join(folder, 'docs'), orcaGroup(at(folder, 'api', 'docs'), { id: 'gone' })).call('describe_change', { title: 'About the group', repositories: [{ name: 'api', branch: 'login', what: 'x' }] })
  const shop = talk(folder, [orcaProject(folder, { members: at(folder, 'api', 'web') })])
  assert.doesNotMatch(await shop.call('changes'), /About the group/)
  await shop.call('describe_change', { title: 'About the project', repositories: [{ name: 'api', what: 'y' }] })
  assert.deepEqual(allDescriptions().filter(({ project }) => project === folder).map(({ title }) => title).sort(), ['About the group', 'About the project'])
})

test("a group never goes on with what somebody said about the folder that it's in", async () => {
  const folder = manyRepos('api', 'docs', 'web')
  for (const name of ['api', 'docs', 'web']) git(join(folder, name), 'switch', '-qc', 'login')
  const talk = (place, projects) => startServer(place, {}, { projects: async () => projects })
  await talk(folder, []).call('describe_change', { title: 'About the folder', repositories: [{ name: 'api', what: 'x' }, { name: 'docs', what: 'y' }] })
  const inGroup = talk(join(folder, 'api'), orcaGroup(at(folder, 'api', 'web'), { id: 'later' }))
  assert.doesNotMatch(await inGroup.call('changes'), /About the folder/)
  await inGroup.call('describe_change', { title: 'About the group', repositories: [{ name: 'api', what: 'z' }] })
  assert.deepEqual(allDescriptions().filter(({ project }) => project === folder).map(({ title, projectId }) => [title, projectId]).sort(), [['About the folder', null], ['About the group', 'group:later']])
})

test('nothing that somebody said about a repository is about another one with its name', async () => {
  const folder = manyRepos('api', 'web')
  const other = join(newFolder(), 'web')
  newRepo(other)
  for (const repo of [...at(folder, 'api', 'web'), other]) git(repo, 'switch', '-qc', 'login')
  const talk = (web) => startServer(join(folder, 'api'), {}, { projects: async () => orcaGroup([join(folder, 'api'), web], { id: 'swapped' }) })
  await sayAbout('group:swapped', true)
  await talk(join(folder, 'web')).call('describe_change', { title: 'About the first one', repositories: [{ name: 'web', what: 'x' }] })
  await talk(join(folder, 'web')).call('describe_change', { title: 'About both', repositories: [{ name: 'api', what: 'y' }] })
  const second = talk(other)
  assert.doesNotMatch(await second.call('changes'), /About the first one/)
  await second.call('describe_change', { title: 'About the second one', repositories: [{ name: 'web', what: 'z' }] })
  const said = allDescriptions().filter(({ projectId }) => projectId === 'group:swapped').map(({ title, repositories }) => [title, repositories.map(({ name, what }) => [name, what])]).sort()
  assert.deepEqual(said, [['About both', [['api', 'y']]], ['About the first one', [['web', 'x']]], ['About the second one', [['web', 'z']]]])
})

/** A change in two repositories of a group, where api waits for web, and what it looks like once others are in the group. */
async function newOrder(id, ...names) {
  const folder = manyRepos(...names)
  const [api, web] = at(folder, ...names)
  for (const repo of [api, web]) {
    git(repo, 'switch', '-qc', 'login')
    commit(repo, { 'login.js': 'x\n' }, 'Let people sign in')
  }
  await sayAbout(`group:${id}`, true)
  const talk = (...members) => startServer(api, {}, { projects: async () => orcaGroup(members, { id }) })
  const seen = async (...members) => {
    const { changes } = await openSession(api, {}, { projects: async () => orcaGroup(members, { id }) }).look()
    return changes.map(({ title, parts, ...change }) => [title, parts.map(({ repo, needs }) => [repo, needs.map((need) => need.repo)]), nextInOrder({ ...change, parts }).map(({ repo }) => repo)])
  }
  await talk(api, web).call('describe_change', { title: 'Sign in', repositories: [{ name: 'web', what: 'x' }, { name: 'api', what: 'y', after: ['web'] }] })
  return { folder, api, web, talk, seen }
}

test('a repository that gets another name in a group keeps what somebody said about it', async () => {
  const { folder, api, web, talk, seen } = await newOrder('wider', 'client/api', 'client/web', 'server/web')
  assert.deepEqual(await seen(api, web), [['Sign in', [['web', []], ['api', ['web']]], ['web']]])
  // With one from somewhere else, the names say where each one is.
  const all = [api, web, join(folder, 'server/web')]
  assert.deepEqual(await seen(...all), [['Sign in', [['client/web', []], ['client/api', ['client/web']]], ['client/web']]])
  assert.doesNotMatch(await talk(...all).call('describe_change', { repositories: [{ name: 'client/api', what: 'z' }] }), /isn't part of this change/)
  assert.deepEqual(await seen(api, web), [['Sign in', [['web', []], ['api', ['web']]], ['web']]])
  assert.equal(allDescriptions().filter(({ projectId }) => projectId === 'group:wider').length, 1)
})

test('what waits for a repository that left the group still waits for it, whatever has its name now', async () => {
  const { api, web, talk, seen } = await newOrder('left', 'api', 'web')
  const other = join(newFolder(), 'web')
  newRepo(other)
  git(other, 'switch', '-qc', 'login')
  const gone = [['Sign in', [['web (left the group)', []], ['api', ['web (left the group)']]], []]]
  assert.deepEqual(await seen(api, other), gone)
  // Another project knows which one of them somebody described in the group.
  const describedIn = async (folder, repo) => {
    const theirs = openSession(folder, {}, { projects: async () => [orcaProject(folder, { members: [repo] }), ...orcaGroup([api, other], { id: 'left' })] })
    await theirs.look()
    return theirs.fromOthers.branches
  }
  assert.deepEqual([await describedIn(dirname(web), web), await describedIn(dirname(other), other)], [[{ repo: 'web', branch: 'login' }], []])
  // Nothing of that gets lost when somebody goes on with the rest.
  await talk(api, other).call('describe_change', { repositories: [{ name: 'api', what: 'z' }] })
  assert.deepEqual(await seen(api, other), gone)
  assert.deepEqual(await seen(api, web), [['Sign in', [['web', []], ['api', ['web']]], ['web']]])
})

test('every repository that left a group has a name of its own', () => {
  const part = (name, folder, after = []) => ({ name, folder: join(root, folder), after })
  const said = { repositories: [part('api', 'api', ['web', 'web (left the group)']), part('web', 'second'), part('web (left the group)', 'first')], without: [{ name: 'docs', folder: join(root, 'docs') }], earlier: [{ repositories: [part('web', 'first')] }] }
  const names = (...repos) => {
    const [{ repositories, without, earlier }] = withNamesIn(repos.map(([name, folder]) => ({ name, folder: join(root, folder) })), [said])
    return [repositories.map(({ name }) => name), repositories[0].after, without[0].name, earlier[0].repositories[0].name]
  }
  const [first, second] = ['web (left the group) (2)', 'web (left the group)']
  assert.deepEqual(names(['api', 'api'], ['web', 'third'], ['docs', 'docs']), [['api', second, first], [second, first], 'docs', first])
  assert.deepEqual(names(['shop/api', 'api'], ['shop/web', 'first'], ['docs', 'other']), [['shop/api', second, 'shop/web'], [second, 'shop/web'], 'docs (left the group)', 'shop/web'])
})

test('an agent hears that a name is about another repository now, before it says anything about that', async () => {
  const folder = manyRepos('api', 'web')
  const other = join(newFolder(), 'web')
  newRepo(other)
  for (const repo of [...at(folder, 'api', 'web'), other]) git(repo, 'switch', '-qc', 'login')
  await sayAbout('group:stale', true)
  let web = join(folder, 'web')
  const talk = () => startServer(join(folder, 'api'), {}, { projects: async () => orcaGroup([join(folder, 'api'), web], { id: 'stale' }) })
  const [first, busy] = [talk(), talk()]
  for (const agent of [first, busy]) assert.match(await agent.call('changes'), /web/)
  web = other
  const describe = (agent, what) => agent.call('describe_change', { title: 'Sign in', repositories: [{ name: 'web', what }] })
  await describe(talk(), 'About the second one')
  const said = () => allDescriptions().filter(({ projectId }) => projectId === 'group:stale').map(({ repositories }) => repositories.map(({ what }) => what))
  const { error } = await describe(first, 'About the first one')
  assert.match(error, /a name is about another repository than before\. Now web is the one in /)
  assert.ok(error.includes(other))
  assert.deepEqual(said(), [['About the second one']])
  // Who asks for several things at once hasn't read the first answer yet.
  const answers = await Promise.all([busy.call('changes'), describe(busy, 'About the first one'), describe(busy, 'About the first one')])
  for (const answer of answers) assert.match(answer.error, /about another repository than before/)
  assert.deepEqual(said(), [['About the second one']])
  // Once is enough.
  await describe(first, 'Looked at it')
  assert.deepEqual(said(), [['Looked at it']])
})

test('an agent never goes on in another project than the one where it started', async () => {
  const folder = manyRepos('api', 'docs', 'web')
  let known = orcaGroup(at(folder, 'api', 'web'), { id: 'before' })
  const { call } = startServer(join(folder, 'api'), {}, { projects: async () => known })
  assert.match(await call('changes'), /web/)
  known = [orcaProject(folder, { members: at(folder, 'api', 'docs') })]
  // It asks Orca again once a minute, and right away when there's a group.
  assert.match((await call('changes')).error, /isn't in the same project anymore as when you started/)
  assert.match((await call('describe_change', { title: 'x', repositories: [{ name: 'api', what: 'x' }] })).error, /isn't in the same project anymore/)

  // This one is about api and what's in there, until somebody says that api belongs together with web.
  newRepo(join(folder, 'api/vendor'))
  git(join(folder, 'api'), 'switch', '-qc', 'login')
  known = orcaGroup(at(folder, 'api', 'web'), { id: 'joined', others: [join(folder, 'docs')] })
  const alone = startServer(join(folder, 'api'), {}, { projects: async () => known })
  assert.match(await alone.call('changes'), /vendor/)
  await sayAbout('group:joined', true)
  assert.match((await alone.call('describe_change', { title: 'x', repositories: [{ name: 'api', what: 'x' }] })).error, /isn't in the same project anymore/)
  assert.equal(allDescriptions().some(({ projectId }) => projectId === 'group:joined'), false)
})

test('a repository of a group that is inside of another one has a workspace of its own', async () => {
  const folder = manyRepos('api')
  const vendor = join(folder, 'api', 'vendor')
  newRepo(vendor)
  git(vendor, 'switch', '-qc', 'login')
  commit(vendor, { 'a.js': 'x\n' }, 'Work')
  const found = await openSession(join(folder, 'api'), {}, { projects: async () => orcaGroup([join(folder, 'api'), vendor], { id: 'inside' }) }).look()
  const { changes: [change], detail } = viewOf(found, { open: { id: viewOf(found).changes[0].id } })
  assert.deepEqual([change.isHere, detail.parts.map(({ root }) => root)], [false, [vendor]])
})

test('nothing happens in a repository that somebody took out of the group', async () => {
  const folder = manyRepos('api', 'docs', 'web')
  let known = orcaGroup(at(folder, 'api', 'docs', 'web'), { id: 'smaller' })
  write(join(folder, 'web'), 'secret.js', 'x\n')
  const { call } = startServer(join(folder, 'api'), {}, { projects: async () => known })
  assert.match(await call('changes'), /web/)
  known = orcaGroup(at(folder, 'api', 'docs'), { id: 'smaller', others: at(folder, 'web') })
  await sayAbout('group:smaller', true)
  assert.doesNotMatch(await call('changes'), /web/)
  // Without a word from Orca, nobody knows.
  known = null
  assert.match((await call('changes')).error, /^Orca doesn't say right now which repositories are in this group/)
  // A multi-repo project goes on with what it knew.
  let projects = [orcaProject(folder)]
  const other = startServer(folder, {}, { projects: async () => projects })
  await other.call('changes')
  projects = null
  assert.match(await other.call('changes'), /^# shop/)
})

test('says before a switch that an agent in another repository can be at work there too', () => {
  const standing = { repo: 'web', folder: '/shop/web', mark: 'x', branch: 'login', head: 'a', home: 'main', elsewhere: [], changed: 0, added: 0, inner: 0 }
  const items = [{ repo: 'web', to: 'main', standing }]
  const how = { isTask: false, agentsAt: () => null, nearby: ['api'] }
  assert.match(questionFor({ action: 'switch' }, items, how).text, /^An agent is at work in api\. It can be at work on this one too/)
  const one = questionFor({ action: 'switch', isOne: true }, items, how)
  assert.deepEqual([one.confirm, one.ask.sure], ['Switch anyway', ['agent']])
  assert.equal(questionFor({ action: 'switch', isOne: true, sure: ['agent'] }, items, how), null)
  assert.equal(questionFor({ action: 'pull' }, items, how), null)
  // When something comes in, it can also have read these files. Only somebody who pulls a single one knows which one that is.
  const behind = [{ repo: 'web', to: null, standing: { ...standing, remote: 'origin', remotes: ['origin'], follows: { remote: 'origin', name: 'login' }, isIts: true, ahead: 0, behind: 1 } }]
  const pull = questionFor({ action: 'pull' }, behind, how)
  assert.deepEqual([pull.title, pull.confirm, pull.ask.sure], ['An agent is at work in api', 'Pull anyway', ['agent']])
  assert.deepEqual([questionFor(pull.ask, behind, how), questionFor({ action: 'pull', isOne: true }, behind, how), questionFor({ action: 'pull' }, behind, { ...how, nearby: [] })], [null, null, null])
  // Saying yes to the plan is no answer to something that wasn't in it.
  const quiet = questionFor({ action: 'switch' }, items, { ...how, nearby: [] })
  assert.deepEqual([quiet.text, quiet.ask.sure], ['', ['plan']])
  const again = questionFor(quiet.ask, items, how)
  assert.match(again.text, /^An agent is at work in api\./)
  assert.equal(questionFor(again.ask, items, how), null)
})

test('what a next step needs that is not checked out gets no button, but a reason', async () => {
  const folder = manyRepos('api', 'web')
  const known = orcaGroup(at(folder, 'api', 'web'))
  git(join(folder, 'web'), 'switch', '-qc', 'login')
  commit(join(folder, 'web'), { 'form.js': 'x\n' }, 'Add the form')
  const nextFrom = async () => {
    const session = openSession(join(folder, 'api'), { 'example/api': [], 'example/web': [] }, { projects: async () => known })
    await session.look()
    await session.askGitHub({ isUrgent: true })
    return viewOf(session.found).changes[0].next
  }
  const { title, inSourceControl, places } = await nextFrom()
  assert.deepEqual([inSourceControl, places], [true, [{ repo: 'web', root: join(folder, 'web') }]], title)
  git(join(folder, 'web'), 'switch', '-q', 'main')
  const lost = await nextFrom()
  assert.deepEqual([lost.title, lost.inSourceControl, lost.places], [title, false, []])
  assert.match(lost.text, /login in web isn't checked out anywhere, so make a workspace with it first\.$/)
})

test('an agent reviews in the workspace of a repository that the change is about, and gets the others from there', async () => {
  const folder = manyRepos('api', 'docs', 'web')
  const known = orcaGroup(at(folder, 'api', 'docs', 'web'))
  const workspaces = at(folder, 'api', 'docs', 'web').map((path) => ({ path, name: 'main' }))
  const change = (...names) => ({ pulls: names.map((name) => ({ repo: `example/${name}` })) })
  const places = await placesIn(workspaces, workspaces[0], known)
  const placeOf = (...names) => placeFor(change(...names), places)
  assert.deepEqual([placeOf('api', 'web').name, placeOf('web', 'docs').name, placeOf('web').name, placeOf('clock')], ['api', 'docs', 'web', null])
  assert.deepEqual(inPlace(change('web', 'docs'), placeOf('web', 'docs')).pulls.map(({ here }) => here.folder), at(folder, 'web', 'docs'))
  // One that nobody can tell anything about is on its own, as before.
  const [unsure] = orcaGroup(at(folder, 'api', 'web'), { id: 'reviews', others: at(folder, 'docs') })
  assert.equal(placeFor(change('api', 'web'), await placesIn(workspaces, workspaces[0], [unsure])).repos.size, 1)
})

// ---- What agents get -------------------------------------------------------------------------------

test('an agent in one repository of a group knows the others, and describes the work in all of them', async () => {
  const { folder, known, api, web } = await newWork()
  write(join(api, 'src'), 'a.js', 'x\n')
  // It can also start somewhere in there.
  const { send, call } = startServer(join(api, 'src'), {}, { projects: async () => known })
  const [{ result: { instructions } }, { result: { tools } }] = await Promise.all([send('initialize', {}), send('tools/list')])
  assert.equal(tools.length, 3)
  assert.ok(instructions.startsWith(`This repository, api, is one of 4 Git repositories that belong together. The others are docs, lib, web (in ${web}). They're in ${folder}, each in the folder with its name, unless`), instructions)
  assert.match(instructions, /When another repository is already on that branch, that's where this work goes on\./)
  const said = await call('changes')
  assert.match(said, /^# shop\n4 repositories\. Each one has a folder of its own, and you're in api\.\n/)
  assert.ok(said.includes(`web, on login, in ${web}: `) && !said.includes(`on login, in ${api}`), said)
  const both = (more = {}) => ({ title: 'Sign in', repositories: [{ name: 'api', what: 'Checks it', after: ['web'] }, { name: 'web', what: 'Has the form' }, ...Object.keys(more).map((name) => ({ name, what: 'x', ...more[name] }))] })
  assert.match(await call('describe_change', both()), /1\. web, on login, in [^\n]+: Has the form\n[^]*2\. api, on login: Checks it\n/)
  // Nobody can tell whose that is, so the agent has to say so.
  assert.match((await call('describe_change', both({ lib: {} }))).error, /^lib is on clean-up, and this repository is on login\. If clean-up has your work, say so with "branch"\./)
  assert.match((await call('describe_change', both({ lib: { branch: 'nothing' } }))).error, /^"nothing" isn't checked out in any folder of lib\. There are: clean-up$/)
  const more = await call('describe_change', both({ lib: { branch: 'clean-up' } }))
  assert.match(more, /lib, on clean-up/)
  // What's in the others and not in this change is somebody else's business.
  write(join(folder, 'docs'), 'loose.md', 'x\n')
  assert.doesNotMatch(await call('describe_change', both()), /docs/)
  assert.match((await call('describe_change', both({ docs: {} }))).error, /^docs is on main, so nobody can tell/)
  // From the main branch, no branch of another one is sure to be the right one.
  const main = startServer(join(folder, 'docs'), {}, { projects: async () => known })
  const about = (more) => ({ title: 'Sign in', repositories: [{ name: 'lib', what: 'x', ...more }] })
  assert.match((await main.call('describe_change', about())).error, /^lib is on clean-up, and this repository isn't on a branch for this change\. If clean-up has your work, say so with "branch"\./)
  assert.match(await main.call('describe_change', about({ branch: 'clean-up' })), /^Saved\./)
  // It's the same when Git can't read the one where the agent is.
  write(join(folder, 'docs'), '.git/index', 'broken')
  assert.match((await main.call('describe_change', about())).error, /^lib is on clean-up, and this repository is one that Git can't read\./)
  remove(join(folder, 'docs', '.git', 'index'))
  git(join(folder, 'docs'), 'reset', '-q')

  // Everybody in the group sees what it said, and nobody else.
  const seenFrom = async (place, projects) => (await openSession(place, {}, { projects: async () => projects }).look()).changes.map(({ title }) => title)
  assert.ok((await seenFrom(join(folder, 'docs'), known)).includes('Sign in'))
  await sayAbout('group:shop', false)
  assert.match((await call('changes')).error, /isn't in the same project anymore as when you started/)
  assert.deepEqual((await startServer(api, {}, { projects: async () => known }).send('tools/list')).result.tools, [])
  await sayAbout('group:shop', true)
})

test('an agent hears nothing about a group that can be anything', async () => {
  const folder = manyRepos('api', 'web', 'clock')
  const known = orcaGroup(at(folder, 'api', 'web'), { id: 'anything', others: at(folder, 'clock') })
  const { send } = startServer(join(folder, 'api'), {}, { projects: async () => known })
  assert.equal('instructions' in (await send('initialize', {})).result, false)
  assert.deepEqual((await send('tools/list')).result.tools, [])
})
