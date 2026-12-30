// Every state of the panel, for `orca plugin check .` and `orca plugin shot . --scenario <name>`.
import { defineCheck } from 'orca/testing'
import type { Branch, Card, Detail, File, Files, Group, Job, Named, Next, Note, Part, Repo, Repositories, Request, Reviews, Size, View, Waiting } from './protocol'

const context = { workspaceId: 'identity:shop', branch: 'main', displayName: 'shop', terminals: [] }
const workspace = { id: context.workspaceId, name: 'shop', isOnThisComputer: true }
const HOUR = 60 * 60_000
const at = Date.now()

const size = (files: number, added: number, removed: number, more: Partial<Size> = {}): Size => ({ files, added, removed, viewed: 0, changedAgain: 0, ...more })
const next = (tone: Next['tone'], title: string, text = '', more: Partial<Next> = {}): Next => ({ tone, title, text, inSourceControl: false, places: [], links: [], ...more })
const file = (path: string, added: number, removed: number, more: Partial<File> = {}): File => ({ path, status: 'M', added, removed, seen: 'new', ...more })
/** One of the two lists of files in a repository. */
const files = (...some: File[]): Files => ({ size: size(some.length, some.reduce((sum, { added }) => sum + added, 0), some.reduce((sum, { removed }) => sum + removed, 0)), files: some, more: 0, problem: '' })
const pull = (number: number, repo: string, label = 'Open', tone: Next['tone'] = 'neutral') => ({ number, url: `https://github.com/example/${repo}/pull/${number}`, title: '', label, tone })
const note = (tone: Note['tone'], text: string): Note => ({ tone, text })

const card = (more: Partial<Card>): Card => ({
  id: 'one', title: 'Let customers order the same things again', branch: 'order-again', authors: ['Claude'], repos: ['shared', 'api', 'web'], way: 'shared → api → web', hasOrder: true, size: size(18, 412, 98), uncommitted: 0,
  pulls: { all: 3, merged: 0 }, next: next('success', 'Merge shared #41 first', 'api and web wait for it.'), approval: null, place: { root: '/tasks/order-again', name: 'order-again' }, elsewhere: null, isHere: true, isFinished: false, changedAt: at - HOUR, ...more
})
const part = (repo: string, more: Partial<Part>): Part => ({
  id: `${repo}\norder-again\ntask:1`, repo, about: null, step: null, purpose: '', branch: 'order-again', where: '', root: null, size: size(4, 30, 2), commits: 2, pull: null, notes: [],
  committed: files(file('src/order.ts', 22, 0, { status: 'A' }), file('src/order.test.ts', 6, 0, { status: 'A' }), file('src/index.ts', 1, 1), file('package.json', 1, 1)), loose: files(), ...more
})
/** All of it is committed, and it's more than anybody has to see here. */
const adds = (...much: [number, number, number]) => ({ size: size(...much), committed: { ...part('any', {}).committed!, size: size(...much) } })
/** What two of them add. Each one says how much of it isn't committed. */
const inApi = { loose: files(file('src/export/csv.ts', 11, 3), file('src/export/csv.test.ts', 18, 0)), committed: files(file('src/export/csv.ts', 46, 0, { status: 'A' }), file('src/export/index.ts', 2, 0, { status: 'A' }), file('src/routes.ts', 7, 1), file('package.json', 1, 1)) }
const inWeb = { loose: files(file('src/orders/Export.tsx', 27, 0, { status: 'A' }), file('src/orders/List.tsx', 6, 2)), committed: files(file('src/orders/api.ts', 9, 0)) }

const ready: Detail = {
  ...card({ size: size(18, 412, 98, { viewed: 6 }), approval: { tone: 'success', title: 'Approved by Codex', text: 'Exactly as it is now.' }, next: next('success', 'Merge shared #41 first', 'api and web wait for it.', { links: [{ label: 'shared #41', url: 'https://github.com/example/shared/pull/41' }] }) }),
  why: 'Half of our customers buy the same things every month, and today they have to find each one again.',
  reason: 'Claude described them as one change.',
  untouched: ['docs'],
  parts: [
    part('shared', { step: 1, purpose: 'Says what it takes to order again', pull: pull(41, 'shared'), notes: [note('success', 'Checks passed'), note('success', 'Approved on GitHub')] }),
    part('api', { step: 2, purpose: 'Puts an old order in the cart', ...adds(9, 280, 71), pull: pull(187, 'api'), notes: [note('success', 'Checks passed'), note('warning', 'Needs a review'), note('neutral', 'Waits for shared')] }),
    part('web', { step: 3, purpose: 'Shows the button next to each past order', ...adds(5, 102, 25), pull: pull(266, 'web', 'Draft'), notes: [note('accent', 'Checks running'), note('neutral', 'Waits for api')] })
  ]
}
const early: Detail = {
  ...card({ id: 'two', title: 'export-csv', branch: 'export-csv', authors: ['Codex'], repos: ['api', 'web'], way: 'api, web', hasOrder: false, size: size(8, 124, 7, { viewed: 3, changedAgain: 1 }), uncommitted: 4, pulls: { all: 0, merged: 0 }, isHere: false, place: null, next: next('warning', "Commit what's left in api and web", "4 files aren't in a commit yet.", { inSourceControl: true }) }),
  why: '',
  reason: 'They only have a branch name in common, so this is a guess.',
  untouched: [],
  parts: [
    part('api', { branch: 'export-csv', purpose: 'Add an export endpoint', where: 'In the original folder', size: size(5, 82, 5), ...inApi, notes: [note('neutral', 'Not pushed')] }),
    part('web', { branch: 'export-csv', purpose: 'Add an export button', where: 'In the original folder', size: size(3, 42, 2), ...inWeb, notes: [note('danger', 'Checks failed: test, lint')] })
  ]
}

/** The same repository can be in two projects. This one only sees what the other one does in it. */
const foreign: Detail = {
  ...card({ id: 'six', title: 'stores', branch: 'stores', repos: ['shared'], way: 'shared', hasOrder: false, size: size(4, 30, 2), pulls: { all: 1, merged: 0 }, place: null, elsewhere: 'another project', isHere: false, next: next('neutral', 'shared #52 is part of another project', 'Look there before you merge it. Something else can have to go first.') }),
  why: '',
  reason: '',
  untouched: [],
  parts: [part('shared', { branch: 'stores', where: 'In another project', pull: pull(52, 'shared'), notes: [note('success', 'Checks passed')] })]
}

const repo = (name: string, more: Partial<Repo> = {}): Repo => ({
  repo: name, branch: 'main', commit: null, mark: name, folder: `/shop/${name}`, home: 'main', isHome: true, follows: 'origin/main', notes: [], pull: null, work: null, fetchedAt: at - 2 * HOUR, whyNoPull: '', whyNoFetch: '', isMine: false, where: '', root: null, ...more
})
const elsewhere = (branch: string) => ({ branch, isHome: false, follows: `origin/${branch}` })
const everyone: Repositories = {
  rows: [
    repo('api', { ...elsewhere('order-again'), notes: [note('warning', '2 files not committed')], pull: pull(187, 'api'), work: { id: 'one', title: 'Let customers order the same things again' } }),
    repo('docs', { notes: [note('accent', '4 to pull')] }),
    repo('search', { notes: [note('accent', '1 to pull')] }),
    repo('web', { ...elsewhere('export-csv'), notes: [note('neutral', '3 not pushed')], work: { id: 'two', title: 'export-csv' } }),
    repo('infra'), repo('mobile'), repo('shared')
  ],
  home: 'main', isTask: false, ownBranch: null, fetchedAt: at - 2 * HOUR, unfetched: 0, away: []
}
const branch = (name: string, hours: number, more: Partial<Branch> = {}): Branch => ({ name, remote: null, at: at - hours * HOUR, isCurrent: false, where: null, ...more })
const branches = [
  branch('order-again', 1, { isCurrent: true }), branch('main', 5), branch('fix-totals', 3, { remote: 'origin' }), branch('passkeys', 26, { where: 'passkeys' }),
  ...['faster-search', 'gift-cards', 'new-taxes', 'refunds', 'try-queues'].map((name, index) => branch(name, 50 + 40 * index))
]
const job = (more: Partial<Job>): Job => ({ kind: 'pull', at, only: null, isRunning: false, isStopping: false, done: 7, total: 7, tone: 'success', title: '', text: '', open: [], fine: [], failed: [], summary: null, ...more })
const pulled = (more: Partial<Job> = {}) => job({ title: '3 updated · 4 had nothing new', fine: [{ repo: 'api', text: '6 new commits' }, { repo: 'docs', text: '4 new commits' }, { repo: 'search', text: '1 new commit' }], summary: { state: 'none', problem: '' }, ...more })

const found: View = {
  project: { name: 'Shop', repos: 7, isTask: true, isMultiRepo: true },
  group: null,
  changes: [
    card({}),
    card({ id: 'two', title: 'export-csv', repos: ['api', 'web'], way: early.way, hasOrder: false, isHere: false, place: null, authors: ['Codex'], size: early.size, uncommitted: early.uncommitted, next: early.next, changedAt: at - 3 * HOUR }),
    card({ id: 'three', title: 'Sign in with a passkey', repos: ['api', 'web', 'docs'], way: 'api → docs, web', isHere: false, place: { root: '/tasks/passkeys', name: 'passkeys' }, size: size(31, 1204, 87, { viewed: 31 }), next: next('accent', 'In review, round 2 of 3'), approval: null, changedAt: at - 26 * HOUR }),
    card({ id: 'four', title: 'Faster search', repos: ['api', 'search'], way: 'search → api', isHere: false, place: { root: '/tasks/search', name: 'search' }, size: size(6, 90, 41), next: next('danger', 'Checks failed in api #44'), approval: { tone: 'warning', title: 'Changed after the approval', text: '' }, changedAt: at - 50 * HOUR })
  ],
  finished: [card({ id: 'five', title: 'New footer', repos: ['web'], way: 'web', isHere: false, isFinished: true, next: next('success', 'Merged'), place: null, changedAt: at - 90 * HOUR })],
  loose: [{ id: 'loose:docs', repo: 'docs', text: '3 files not committed on main', size: size(3, 12, 4) }],
  waiting: [{ id: 'run', title: 'Fix the login on phones', text: 'Claude is on it. Nothing to see yet.', at }],
  quiet: ['mobile', 'infra'],
  older: [{ repo: 'web', branch: 'try-new-colors', at: at - 2000 * HOUR }],
  leftOut: ['scratch'],
  problems: [],
  github: { at: at - 20_000, problem: null, missing: [], isUsed: true },
  detail: null,
  repositories: everyone,
  at
}
const empty: View = { ...found, changes: [], finished: [], loose: [], waiting: [], older: [], leftOut: [], quiet: ['api', 'docs', 'infra', 'mobile', 'search', 'shared', 'web'] }

/** Every repository is a project of its own in Orca, and they're in one group there. This one has api open. */
const group: Group = { id: 'group:shop', mark: 'shop', mine: 'api', names: ['api', 'docs', 'infra', 'mobile', 'search', 'shared', 'web'], isTogether: true, isAsked: false, why: "They're in one group in Orca's sidebar, and have the folder shop for themselves." }
const asGroup: Repositories = {
  ...everyone,
  rows: everyone.rows.map((row) => ({ ...row, isMine: row.repo === 'api', root: row.repo === 'api' ? null : `/shop/${row.repo}`, ...(row.repo === 'shared' && { ...elsewhere('order-again'), home: 'order-again', isHome: true, where: 'order-again' }) })),
  ownBranch: 'order-again'
}
const apart = (more: Partial<Group> = {}): View => ({ ...empty, project: { ...found.project, name: 'api', repos: 0, isTask: false, isMultiRepo: false }, group: { id: 'group:work', mark: 'work', mine: 'api', names: ['api', 'docs', 'web'], isTogether: false, isAsked: true, why: "They're in one group in Orca's sidebar. That can be for one project, or for several that have nothing to do with each other. clock and notes are in the same folder and aren't in the group, so nobody can tell.", ...more } })
const KEPT: Partial<Group> = { isAsked: false, why: "You chose to keep api, docs and web separate. They're in the same group in Orca's sidebar." }
const inGroup: Detail = {
  ...early, repos: ['api', 'web', 'shared'], way: 'shared → api → web', isHere: true,
  next: next('warning', "Commit what's left in api and web", "4 files aren't in a commit yet.", { inSourceControl: true, places: [{ repo: 'api', root: '/shop/api' }, { repo: 'web', root: '/shop/web' }] }),
  parts: [part('shared', { branch: 'export-csv', purpose: 'Say what a line looks like', where: 'In export-csv', root: '/worktrees/shared/export-csv', notes: [note('neutral', 'Not pushed')] }), ...early.parts.map((item) => (item.repo === 'web' ? { ...item, root: '/shop/web' } : { ...item, where: 'In this workspace' }))]
}

const MINUTE = 60_000
const waiting = (repo: string, number: number, more: Partial<Waiting> = {}): Waiting => ({ key: `example/${repo}#${number}`, repo, number, url: `https://github.com/example/${repo}/pull/${number}`, title: 'Let customers order the same things again', step: null, size: '4 files, +30 −25', isReadable: true, notes: [note('success', 'Checks passed')], ...more })
const request = (more: Partial<Request> = {}): Request => ({
  id: 'again', title: 'Let customers order the same things again', who: 'ana asks for your review', at: at - 4 * MINUTE, reason: 'ana linked these as one change.', also: '', place: { id: 'shop', name: 'shop', isHere: true, isGroup: false },
  pulls: [waiting('shared', 41, { step: 1 }), waiting('api', 187, { step: 2, size: '9 files, +280 −71' }), waiting('web', 266, { step: 3, size: '5 files, +102 −25', notes: [note('accent', 'Checks running')] })],
  review: { state: 'none', doing: '', agent: '', at: null, news: '', problem: '' }, ...more
})
const guess = request({ id: 'export', title: 'export-csv', at: at - 3 * HOUR, reason: "These only have an author and a branch name in common, so this is a guess. Leave out what doesn't belong.", pulls: [waiting('api', 190, { title: 'Export orders as CSV' }), waiting('web', 271, { title: 'A button for the export', notes: [note('danger', 'Checks failed: test, lint')] })] })
const single = request({ id: 'docs', title: 'Say how refunds work', who: 'Assigned to you, made by ben', at: at - 26 * HOUR, reason: '', pulls: [waiting('docs', 12, { title: 'Say how refunds work', size: '1 file, +18 −2' })] })
const reviewsOf = (changes: Request[], more: Partial<Reviews> = {}): Reviews => ({ login: 'marta', at: at - 20_000, problem: null, isKnown: true, count: changes.length, more: 0, changes, ...more })
const quiet = reviewsOf([])
const AGENTS = [{ id: 'claude', name: 'Claude', isDefault: true }, { id: 'codex', name: 'Codex', isDefault: false }]
const EFFORTS = { model: { id: 'claude-opus-5-6', name: 'Opus 5.6' }, efforts: ['Low', 'Medium', 'High', 'Extra high', 'Max'].map((name) => ({ id: name.toLowerCase().replace('extra ', 'x'), name })) }

const seeing = (view: View | null, more: object = {}) => ({
  requests: { look: { workspace, view, job: null, againInMs: 30_000, reviews: quiet, isForReviews: false }, agents: AGENTS, efforts: EFFORTS, startReview: quiet, openReview: null, openWorkspace: null, openSourceControl: null, act: { job: null, question: null }, stop: null, forget: null, branches: { branches, more: 0 }, ...more },
  events: [{ event: 'workspace.changed' as const, payload: { context } }]
})
const opened = (detail: Detail, group: Group | null = null) => ({ ...seeing({ ...found, group, detail }), persisted: { workspace: { open: { id: detail.id, parts: detail.parts.map(({ id }) => id) } } } })
/** The second tab. */
const second = (repositories: Repositories, { job = null, repo = null, group = null }: { job?: Job | null; repo?: string | null; group?: Group | null } = {}) => ({
  ...seeing({ ...found, repositories }, { look: { workspace, view: { ...found, group, repositories }, job, againInMs: 30_000, reviews: quiet, isForReviews: false } }), persisted: { workspace: { tab: 'repositories', repo } }
})

/** The third tab. */
const third = (reviews: Reviews, more: { agents?: typeof AGENTS; reviewer?: { agent: string | null; effort: Named | null }; view?: View } = {}) => ({
  ...seeing(null, { look: { workspace, view: more.view ?? found, job: null, againInMs: 30_000, reviews, isForReviews: false }, agents: more.agents ?? AGENTS }), persisted: { workspace: { tab: 'reviews' }, plugin: { reviewer: more.reviewer ?? { agent: null, effort: null } } }
})

export default defineCheck({
  list: seeing(found),
  'list with problems': seeing({ ...found, changes: [...found.changes, foreign], problems: ["Git can't read web. Run git status in it to see why."], github: { at: null, problem: "GitHub's command line isn't signed in. Run gh auth login in a terminal.", missing: ['example/infra'], isUsed: true } }),
  empty: seeing(empty),
  'ready to merge': opened(ready),
  'still going': opened(early),
  'nothing committed yet': opened({ ...early, size: size(4, 62, 5), parts: early.parts.map((item) => ({ ...item, commits: 0, committed: files(), size: item.loose!.size, notes: [] })) }),
  'files that somebody has read': opened({ ...early, parts: early.parts.map((item) => ({ ...item, loose: { ...item.loose!, files: item.loose!.files.map((one, index) => ({ ...one, seen: index ? 'viewed' as const : 'changed' as const })) } })) }),
  'a lot of files': opened({ ...early, size: size(1240, 48210, 9120), uncommitted: 1236, parts: [part('api', { branch: 'export-csv', where: 'In the original folder', size: size(1240, 48210, 9120), committed: inApi.committed, loose: { ...files(...Array.from({ length: 100 }, (_, index) => file(`src/generated/${'abcde'[index % 5]}/model-${index}.ts`, 40, 7))), size: size(1236, 48160, 9118), more: 1136 } })] }),
  'a lot of repositories': opened({ ...early, uncommitted: 62, parts: Array.from({ length: 31 }, (_, index) => {
    const { loose, committed, ...others } = part(`service-${index}`, { branch: 'export-csv', where: 'In the original folder', notes: [note('warning', '2 files not committed')] })
    return others
  }) }),
  "files that Git can't compare": opened({ ...early, parts: early.parts.map((item) => ({ ...item, loose: { ...files(), problem: "Git can't compare 2 files with the last commit." } })) }),
  'something is more urgent than its review': opened({ ...early, next: next('warning', 'web is in the middle of a rebase', '2 files have conflicts.', { inSourceControl: true }), approval: { tone: 'accent', title: 'In review, round 1 of 3', text: 'Codex has the word.' } }),
  'in another project': opened(foreign),
  'nothing yet': opened({ ...ready, title: 'new-idea', branch: null, authors: [], repos: [], way: '', parts: [], why: '', reason: '', approval: null, size: size(0, 0, 0), untouched: ['api', 'web'], next: next('neutral', 'Nothing changed yet') }),
  'one repository': seeing({ ...empty, project: { ...found.project, repos: 1 } }),
  'another computer': seeing(null, { look: { workspace: { ...workspace, isOnThisComputer: false }, view: null, job: null, againInMs: 30_000, reviews: quiet, isForReviews: false } }),
  'no workspace': { events: [{ event: 'workspace.changed' as const, payload: { context: null } }] },
  repositories: second(everyone),
  'one repository of a group': seeing({ ...found, group, project: { ...found.project, isTask: false, isMultiRepo: false }, leftOut: ['scratch'] }),
  'a change in a group': opened(inGroup, group),
  'the repositories of a group': second(asGroup, { group }),
  'another repository of a group': second(asGroup, { group, repo: 'shared' }),
  'a group that can be anything': seeing(apart()),
  'a group that somebody keeps apart': seeing(apart(KEPT)),
  'a repository with others inside, apart from its group': seeing({ ...found, project: { ...found.project, name: 'api', repos: 2, isTask: false, isMultiRepo: false }, group: apart(KEPT).group }),
  'its repositories': second({ ...everyone, rows: [repo('api', { isMine: true }), repo('api/vendor/tax')] }, { group: apart(KEPT).group }),
  'repositories in a task': second({ ...everyone, rows: [repo('api', { ...elsewhere('order-again'), home: 'order-again', isHome: true, notes: [note('neutral', 'Not on a remote yet')] }), repo('web', { ...elsewhere('try-colors'), home: 'order-again' })], home: 'order-again', isTask: true, away: ['docs', 'infra', 'mobile', 'search', 'shared'] }),
  'repositories with other main branches': second({ ...everyone, rows: [...everyone.rows.slice(1), repo('old', { branch: 'master', home: 'master' }), repo('strange', { branch: 'x', home: null, isHome: false, follows: null })], home: null }),
  'while it pulls': second(everyone, { job: job({ isRunning: true, done: 3, tone: 'accent', title: 'Pulling 3 of 7', text: 'infra, mobile and shared' }) }),
  'after it pulled': second(everyone, { job: job({
    tone: 'danger', title: '2 updated · 2 had nothing new · 1 skipped · 2 failed', failed: ['infra', 'mobile'].map((name) => ({ repo: name, folder: `/shop/${name}`, branch: 'main' })), summary: { state: 'none', problem: '' }, fine: [{ repo: 'docs', text: '4 new commits' }, { repo: 'search', text: '1 new commit' }],
    open: [{ repos: ['infra', 'mobile'], tone: 'danger', text: "Can't reach origin. Are you online?" }, { repos: ['api'], tone: 'warning', text: '2 files not committed. To pull it anyway, press it in the list.' }]
  }) }),
  'after it pulled without problems': second(everyone, { job: pulled() }),
  'while it opens an agent': second(everyone, { job: pulled({ summary: { state: 'opening', problem: '' } }) }),
  'after it opened an agent': second(everyone, { job: pulled({ summary: { state: 'open', problem: '' } }) }),
  'without an agent to open': second(everyone, { job: pulled({ summary: { state: 'none', problem: "Choose a default agent in Settings → Agents first. Auto isn't enough, because Orca doesn't say which one that is." } }) }),
  'one of the repositories': second(everyone, { repo: 'api' }),
  'one repository after a pull': second(everyone, { repo: 'docs', job: job({ only: 'docs', title: 'docs was updated', text: '4 new commits', summary: { state: 'none', problem: '' } }) }),
  "a repository that Git can't read": second({ ...everyone, rows: [repo('web', { branch: null, home: null, isHome: false, follows: null, fetchedAt: null, notes: [note('danger', "Git can't read it. Run git status in it to see why.")], whyNoPull: "Git can't read it. Run git status in it to see why.", whyNoFetch: "Git can't read it. Run git status in it to see why." })] }, { repo: 'web' }),
  reviews: third(reviewsOf([request(), guess, single]), { reviewer: { agent: 'claude', effort: { id: 'high', name: 'High' } } }),
  'reviews without an agent': third(reviewsOf([request()]), { agents: AGENTS.map((agent) => ({ ...agent, isDefault: false })) }),
  'reviews with an agent that is gone': third(reviewsOf([request()]), { reviewer: { agent: 'gemini', effort: null } }),
  'while a review starts': third(reviewsOf([request({ review: { state: 'starting', doing: 'Getting the newest commits', agent: '', at: null, news: '', problem: '' } })])),
  'after a review started': third(reviewsOf([request({ review: { state: 'open', doing: '', agent: 'Claude', at: at - 12 * MINUTE, news: '', problem: '' } })])),
  'something changed after a review': third(reviewsOf([request({ review: { state: 'open', doing: '', agent: 'Claude', at: at - 2 * HOUR, news: "api changed since then. web wasn't part of it.", problem: '' } })])),
  "a review that couldn't start": third(reviewsOf([request({ review: { state: 'none', doing: '', agent: '', at: null, news: '', problem: "api #187: Can't reach origin. Are you online? Nothing was started." } })])),
  'reviews in another project': third(reviewsOf([request({ place: { id: 'shop', name: 'shop', isHere: false, isGroup: false }, also: 'Also part of it, but not waiting for you: example/docs#7.' }), request({ id: 'far', title: 'Fix the clock', reason: '', place: null, pulls: [waiting('clock', 3, { title: 'Fix the clock', isReadable: false, notes: [note('warning', "This repository isn't in Orca")] })] })]), { view: { ...empty, project: { ...found.project, repos: 1 } } }),
  'reviews in a group': third(reviewsOf([request({ place: { id: 'shared', name: 'shared', isHere: false, isGroup: true } })]), { view: { ...found, group } }),
  'nothing to review': third(quiet),
  'nobody knows what to review': third(reviewsOf([], { login: null, at: null, isKnown: false, problem: "GitHub's command line isn't signed in. Run gh auth login in a terminal." })),
  'reviews that can be old': third(reviewsOf([request()], { problem: "GitHub didn't answer in time." }))
})
