// Made-up pieces of work, for the tests that need no repository.
import { join } from 'node:path'

export const SHOP = join('/code', 'shop')
export const project = { name: 'shop', folder: SHOP, here: SHOP, isTask: false, isMultiRepo: true, leftOut: [], repos: ['api', 'docs', 'shared', 'web'].map((name) => ({ name, folder: join(SHOP, name) })) }
export const TASK = join('/tasks', 'login')
export const task = (id = 'login') => ({ kind: 'task', id: `task:${id}`, root: join('/tasks', id), name: id })
export const original = { kind: 'original', id: 'original', root: null, name: null }

/** A piece of work with one changed file, unless it says something else. */
export function piece(repo, branch, more = {}) {
  const place = more.place ?? null
  return {
    id: [repo, branch ?? '', place?.id ?? ''].join('\n'), repo, about: null, branch, place, folder: join(place?.root ?? SHOP, repo), source: join(SHOP, repo), isCheckedOut: Boolean(place), isLoose: !branch || branch === 'main',
    startedAt: null, task: null, isOver: false, isAway: false, isAside: false, alsoIn: null, moreIn: [], hasLanded: false, tip: null, had: [], reviewedOn: null, slug: `example/${repo}`, pull: null, otherPulls: [], isFollowed: true, busy: null, into: 'main', isIntoHere: true, isMixed: false, uncommitted: 0, conflicts: 0, earlier: {}, sinceHead: null, inCommits: [], apart: null, github: 'known', pushed: null, base: 'b', head: 'h',
    commits: [{ id: 'h', title: 'Do it', agents: [] }], otherCommits: [], files: [{ path: 'app.js', status: 'M', added: 1, removed: 1 }], isEmpty: false, changedAt: 1, problem: null, notPushed: null, notHere: 0, notInPull: null, onlyInPull: null, ...more
  }
}

/** A description, as `descriptionsFor` reads it. Somebody said all of it at once, unless a part says something else. */
export function described(more) {
  const all = { id: 'rename-1a2b', project: SHOP, task: null, place: null, title: 'Rename the seller', why: '', by: 'Claude', chats: [], createdAt: 1, updatedAt: 1, repositories: [], without: [], earlier: [], ...more }
  const partsOf = ({ repositories, updatedAt }) => repositories.map((part) => ({ goesTo: null, at: updatedAt, orderAt: part.at ?? updatedAt, ...part }))
  return { ...all, repositories: partsOf(all), without: all.without.map((item) => (typeof item === 'string' ? { name: item, at: all.updatedAt } : item)), earlier: all.earlier.map((item) => ({ ...item, repositories: partsOf(item) })) }
}

/** A file without a commit that was there before a task, next to the one that the task changed. */
export const withEarlierFile = (task) => ({ earlier: { [task]: [{ path: 'notes.txt', from: null }] }, files: [...piece('api').files, { path: 'notes.txt', status: 'A', added: 1, removed: 0, isLoose: true }] })

/** A task of Adversarial Collab, as `runsWhere` reads it. */
export const run = (more) => ({
  id: 'login-1a2b', title: 'Fix the login', folder: SHOP, status: 'approved', createdAt: 1, updatedAt: Date.now(), lead: 'Claude', chat: null, reviewers: ['Codex'], maxRounds: 3, start: null, staysOnBranch: false,
  rounds: [{ number: 1, result: 'approved', commits: [{ repo: 'api', id: 'h', branch: 'login', base: 'b' }] }], ...more
})
