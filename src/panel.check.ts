// Every state of the panel, for `orca plugin check .` and `orca plugin shot . --scenario <name>`.
import { defineCheck } from 'orca/testing'
import type { Card, Detail, File, Next, Note, Part, Size, View } from './protocol'

const context = { workspaceId: 'identity:shop', branch: 'main', displayName: 'shop', terminals: [] }
const workspace = { id: context.workspaceId, name: 'shop', isOnThisComputer: true }
const HOUR = 60 * 60_000
const at = Date.now()

const size = (files: number, added: number, removed: number, more: Partial<Size> = {}): Size => ({ files, added, removed, viewed: 0, changedAgain: 0, ...more })
const next = (tone: Next['tone'], title: string, text = '', more: Partial<Next> = {}): Next => ({ tone, title, text, inSourceControl: false, links: [], ...more })
const file = (path: string, added: number, removed: number, more: Partial<File> = {}): File => ({ path, status: 'M', added, removed, seen: 'new', isLoose: false, ...more })
const pull = (number: number, repo: string, label = 'Open', tone: Next['tone'] = 'neutral') => ({ number, url: `https://github.com/example/${repo}/pull/${number}`, title: '', label, tone })
const note = (tone: Note['tone'], text: string): Note => ({ tone, text })

const card = (more: Partial<Card>): Card => ({
  id: 'one', title: 'Let customers order the same things again', branch: 'order-again', authors: ['Claude'], repos: ['shared', 'api', 'web'], way: 'shared → api → web', hasOrder: true, size: size(18, 412, 98),
  pulls: { all: 3, merged: 0 }, next: next('success', 'Merge shared #41 first', 'api and web wait for it.'), approval: null, place: { root: '/tasks/order-again', name: 'order-again' }, elsewhere: null, isHere: true, isFinished: false, changedAt: at - HOUR, ...more
})
const part = (repo: string, more: Partial<Part>): Part => ({
  id: `${repo}\norder-again\ntask:1`, repo, about: null, step: null, purpose: '', branch: 'order-again', where: '', size: size(4, 30, 2), commits: 2, pull: null, notes: [],
  files: [file('src/order.ts', 24, 0, { status: 'A' }), file('src/order.test.ts', 6, 0, { status: 'A' }), file('src/index.ts', 1, 1), file('package.json', 1, 1)], moreFiles: 0, ...more
})

const ready: Detail = {
  ...card({ size: size(18, 412, 98, { viewed: 6 }), approval: { tone: 'success', title: 'Approved by Codex', text: 'Exactly as it is now.' }, next: next('success', 'Merge shared #41 first', 'api and web wait for it.', { links: [{ label: 'shared #41', url: 'https://github.com/example/shared/pull/41' }] }) }),
  why: 'Half of our customers buy the same things every month, and today they have to find each one again.',
  reason: 'Claude described them as one change.',
  untouched: ['docs'],
  parts: [
    part('shared', { step: 1, purpose: 'Says what it takes to order again', pull: pull(41, 'shared'), notes: [note('success', 'Checks passed'), note('success', 'Approved on GitHub')] }),
    part('api', { step: 2, purpose: 'Puts an old order in the cart', size: size(9, 280, 71), pull: pull(187, 'api'), notes: [note('success', 'Checks passed'), note('warning', 'Needs a review'), note('neutral', 'Waits for shared')] }),
    part('web', { step: 3, purpose: 'Shows the button next to each past order', size: size(5, 102, 25), pull: pull(266, 'web', 'Draft'), notes: [note('accent', 'Checks running'), note('neutral', 'Waits for api')] })
  ]
}
const early: Detail = {
  ...card({ id: 'two', title: 'export-csv', branch: 'export-csv', authors: ['Codex'], repos: ['api', 'web'], way: 'api, web', hasOrder: false, size: size(7, 143, 12, { viewed: 3, changedAgain: 2 }), pulls: { all: 0, merged: 0 }, isHere: false, place: null, next: next('warning', "Commit what's left in web", "2 files aren't in a commit yet.", { inSourceControl: true }) }),
  why: '',
  reason: 'They only have a branch name in common, so this is a guess.',
  untouched: [],
  parts: [
    part('api', { branch: 'export-csv', purpose: 'Add an export endpoint', where: 'In the original folder', notes: [note('neutral', 'Not pushed')] }),
    part('web', { branch: 'export-csv', purpose: 'Add an export button', where: 'In the original folder', size: size(3, 40, 2), notes: [note('warning', '2 files not committed'), note('danger', 'Checks failed: test, lint')] })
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

const found: View = {
  project: { name: 'Shop', repos: 6, isTask: true, isMultiRepo: true },
  changes: [
    card({}),
    card({ id: 'two', title: 'export-csv', repos: ['api', 'web'], way: early.way, hasOrder: false, isHere: false, place: null, authors: ['Codex'], size: early.size, next: early.next, changedAt: at - 3 * HOUR }),
    card({ id: 'three', title: 'Sign in with a passkey', repos: ['api', 'web', 'docs'], way: 'api → docs, web', isHere: false, place: { root: '/tasks/passkeys', name: 'passkeys' }, size: size(31, 1204, 87, { viewed: 31 }), next: next('accent', 'In review, round 2 of 3'), approval: null, changedAt: at - 26 * HOUR }),
    card({ id: 'four', title: 'Faster search', repos: ['api', 'search'], way: 'search → api', isHere: false, place: { root: '/tasks/search', name: 'search' }, size: size(6, 90, 41), next: next('danger', 'Checks failed in api #44'), approval: { tone: 'warning', title: 'Changed after the approval', text: '' }, changedAt: at - 50 * HOUR })
  ],
  finished: [card({ id: 'five', title: 'New footer', repos: ['web'], way: 'web', isHere: false, isFinished: true, next: next('success', 'Merged'), place: null, changedAt: at - 90 * HOUR })],
  loose: [{ id: 'loose:docs', repo: 'docs', text: '3 files on main', size: size(3, 12, 4) }],
  waiting: [{ id: 'run', title: 'Fix the login on phones', text: 'Claude is on it. Nothing to see yet.', at }],
  quiet: ['mobile', 'infra'],
  older: [{ repo: 'web', branch: 'try-new-colors', at: at - 2000 * HOUR }],
  leftOut: ['scratch'],
  problems: [],
  github: { at: at - 20_000, problem: null, missing: [], isUsed: true },
  detail: null,
  at
}
const empty: View = { ...found, changes: [], finished: [], loose: [], waiting: [], older: [], leftOut: [], quiet: ['api', 'docs', 'infra', 'mobile', 'shared', 'web'] }

const seeing = (view: View | null, more: object = {}) => ({
  requests: { look: { workspace, view, againInMs: 30_000 }, openReview: null, openWorkspace: null, openSourceControl: null, ...more },
  events: [{ event: 'workspace.changed' as const, payload: { context } }]
})
const opened = (detail: Detail) => ({ ...seeing({ ...found, detail }), persisted: { workspace: { open: { id: detail.id, parts: detail.parts.map(({ id }) => id) } } } })

export default defineCheck({
  list: seeing(found),
  'list with problems': seeing({ ...found, changes: [...found.changes, foreign], problems: ["Git can't read web. Run git status in it to see why."], github: { at: null, problem: "GitHub's command line isn't signed in. Run gh auth login in a terminal.", missing: ['example/infra'], isUsed: true } }),
  empty: seeing(empty),
  'ready to merge': opened(ready),
  'still going': opened(early),
  'something is more urgent than its review': opened({ ...early, next: next('warning', 'web is in the middle of a rebase', '2 files have conflicts.', { inSourceControl: true }), approval: { tone: 'accent', title: 'In review, round 1 of 3', text: 'Codex has the word.' } }),
  'in another project': opened(foreign),
  'nothing yet': opened({ ...ready, title: 'new-idea', branch: null, authors: [], repos: [], way: '', parts: [], why: '', reason: '', approval: null, size: size(0, 0, 0), untouched: ['api', 'web'], next: next('neutral', 'Nothing changed yet') }),
  'one repository': seeing({ ...empty, project: { ...found.project, repos: 1 } }),
  'another computer': seeing(null, { look: { workspace: { ...workspace, isOnThisComputer: false }, view: null, againInMs: 30_000 } }),
  'no workspace': { events: [{ event: 'workspace.changed' as const, payload: { context: null } }] }
})
