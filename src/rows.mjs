// What the panel says about the repositories themselves: the branch that each one is on, what's between that and its
// remote, and what became of them after somebody pressed a button. The work in them is in view.mjs.
import { isInside, isSame } from './paths.mjs'
import { nameOf, pullOf, switchOf, uncommitted, UNREADABLE } from './standing.mjs'
import { broughtBy } from './summary.mjs'
import { listed, number, plural, pullView, titleOf } from './view.mjs'

const note = (tone, text) => ({ tone, text })
/** The ones with the same text together. */
const together = (items) => [...Map.groupBy(items, ({ tone, text }) => `${tone} ${text}`).values()].map(([first, ...others]) => ({ repos: [first, ...others].map(({ repo }) => repo), tone: first.tone, text: first.text }))

// ---- Every repository --------------------------------------------------------------------------

/** What to know about one of them, the most urgent first. */
function notesOf(standing) {
  if (standing.isUnreadable) return [note('danger', UNREADABLE)]
  const { isBare, busy, branch, head, isLone, changed, added, inner, follows, isIts, isUnclear, namesake, ahead, behind, remote } = standing
  const between = () => {
    if (!remote) return note('neutral', 'No remote')
    if (namesake) return note('neutral', `Doesn't follow ${nameOf(namesake)}`)
    if (isUnclear) return note('neutral', `Follows ${nameOf(follows)}`)
    if (!follows || !isIts) return note('neutral', 'Not on a remote yet')
    if (behind === null) return note('neutral', `Nobody here knows what's in ${nameOf(follows)}`)
    if (ahead && behind) return note('warning', `${plural(ahead, 'commit')} here and ${number(behind)} on ${nameOf(follows)}`)
    if (behind) return note('accent', `${number(behind)} to pull`)
    return ahead ? note('neutral', `${number(ahead)} not pushed`) : null
  }
  return [
    busy && note('warning', `In the middle of a ${busy}`),
    isBare ? note('neutral', 'A bare repository, so nothing is checked out') : !branch && note('warning', isLone ? "At a commit that isn't on any branch" : 'No branch is checked out'),
    branch && !head && note('neutral', 'No commit yet'),
    (changed > 0 || added > 0 || inner > 0) && note('warning', uncommitted(standing)),
    branch && head && between()
  ].filter(Boolean)
}

/**
 * What somebody works on where a repository is checked out, as far as the panel has a page for it. Others can have a
 * branch with the same name, and that's their work.
 */
function workIn({ changes, notOnABranch }, { repo, branch, folder, home }, names) {
  const isHere = (part) => part.repo === repo && part.folder === folder && part.isCheckedOut
  const loose = notOnABranch.find(isHere)
  if (loose) return { work: { id: `loose:${loose.id}`, title: null }, pull: null }
  // After the end of some work on the main branch, that's everybody's again.
  const [change] = changes.filter(({ parts, isFinished }) => parts.some(isHere) && !(isFinished && branch === home)).sort((a, b) => Number(a.isFinished) - Number(b.isFinished))
  return { work: change ? { id: change.id, title: titleOf(change, names) } : null, pull: change?.parts.find(isHere).pull ?? null }
}

/** Whether pulling can do something, as far as anybody knows before it asks the remote. */
const canPull = (standing) => pullOf({ ...standing, ahead: 0, behind: 1, changed: 0 })

/**
 * Where a repository of a group is, when that's not in its original folder, and whether it's the one that's open. In every
 * other project, all of them are in the same workspace.
 */
function placeIn({ isGroup, group, repos }, { repo, folder }, names) {
  if (!isGroup) return { isMine: false, where: '', root: null }
  const isMine = repo === group.mine
  const { isWorktree } = repos.find(({ name }) => name === repo)
  return { isMine, where: isWorktree && !isMine ? (names.get(folder) ?? folder) : '', root: isMine ? null : folder }
}

function rowOf(found, standing, names) {
  const { repo, mark, isUnreadable = false, branch = null, head = null, home = null, follows = null, isIts, remotes = [], fetchedAt = null } = standing
  const { work, pull } = isUnreadable ? { work: null, pull: null } : workIn(found, standing, names)
  const { state, text } = canPull(standing)
  return {
    repo,
    branch,
    commit: branch || !head ? null : head.slice(0, 7),
    mark,
    folder: standing.folder,
    home,
    isHome: Boolean(branch) && branch === home,
    follows: follows && isIts ? nameOf(follows) : null,
    notes: notesOf(standing),
    pull: pull && pullView(pull),
    work,
    fetchedAt,
    whyNoPull: state === 'ready' ? '' : text,
    whyNoFetch: isUnreadable ? UNREADABLE : remotes.length ? '' : 'It has no remote.',
    ...placeIn(found.project, standing, names)
  }
}

/** The branch of the repository that's open in a group, unless that's where everybody is. */
function ownBranchIn(rows, isWorktree) {
  const mine = rows.find(({ isMine }) => isMine)
  return mine && (!mine.isHome || isWorktree.has(mine.repo)) ? mine.branch : null
}

/** Every repository in the folder that's open, by name. The ones that need somebody come first. */
export function repositoriesOf(found, { names = new Map() } = {}) {
  const { project, standings } = found
  const isUrgent = ({ notes }) => notes.some(({ tone }) => tone !== 'neutral')
  const rows = standings.map((standing) => rowOf(found, standing, names)).sort((a, b) => Number(isUrgent(b)) - Number(isUrgent(a)) || a.repo.localeCompare(b.repo, 'en'))
  // A worktree belongs on its own branch, and that says nothing about the others.
  const isWorktree = new Set(project.repos.filter((repo) => repo.isWorktree).map(({ name }) => name))
  const homes = new Set(rows.filter(({ repo }) => !isWorktree.has(repo)).map(({ home }) => home).filter(Boolean))
  const times = rows.filter(({ whyNoFetch }) => !whyNoFetch).map(({ fetchedAt }) => fetchedAt)
  return {
    rows,
    /** Null when it isn't the same for all of them. */
    home: homes.size === 1 ? [...homes][0] : null,
    isTask: project.isTask,
    ownBranch: ownBranchIn(rows, isWorktree),
    /** Since then, nobody here knows what's new in all of them. Null when nobody asked for some of them yet. */
    fetchedAt: times.length && times.every(Boolean) ? Math.min(...times) : null,
    unfetched: times.filter((time) => !time).length,
    away: project.repos.filter(({ checkout }) => !checkout).map(({ name }) => name)
  }
}

/** The most branches to show. After some years, a repository can have thousands. */
const MOST_BRANCHES = 2000

/**
 * The branches that a repository can go to: the one that it's on, then where it belongs, and then the newest first.
 * @param {{ path: string, name: string }[]} workspaces Orca's, because people know a folder by that name.
 * @param {string | null} [original] The folder of the repository itself, when it's a workspace of its own. Orca calls that
 *   one like its branch.
 */
export function branchRows(branches, { branch, folder, home }, workspaces, original = null) {
  const whereIs = (path) => {
    if (original && isSame(path, original)) return 'the original folder'
    const [workspace] = workspaces.filter((item) => isInside(path, item.path)).sort((a, b) => b.path.length - a.path.length)
    return workspace?.name ?? path
  }
  const isHere = (item) => !item.remote && item.name === branch
  const place = (item) => (isHere(item) ? 0 : item.name === home ? 1 : 2)
  return {
    branches: branches.toSorted((a, b) => place(a) - place(b)).slice(0, MOST_BRANCHES).map((item) => {
      const isCurrent = isHere(item)
      return { name: item.name, remote: item.remote, at: item.at || null, isCurrent, where: item.folder && !isCurrent && !isInside(folder, item.folder) ? whereIs(item.folder) : null }
    }),
    more: Math.max(0, branches.length - MOST_BRANCHES)
  }
}

// ---- Before something happens ------------------------------------------------------------------

const AT_WORK = 'An agent is at work here'

/**
 * Whether an agent in another repository of a group matters too, because it can be at work on these from there. Somebody who
 * pulls only one knows which one that is.
 */
const asksNearby = ({ action, isOne }) => action === 'switch' || !isOne

/**
 * What an agent that's at work has against it, right before it happens. Null when nobody minds, or when somebody said
 * yes to that. See `questionFor` for what's before that.
 * @param {'in' | 'around' | null} where Whether the agent is in this folder, or in one around it.
 * @param {string[]} [nearby] The repositories of a group where one is at work.
 */
export function objectionTo({ action, isOne = false, sure = [] }, where, nearby = []) {
  if (!where && asksNearby({ action, isOne }) && nearby.length && !sure.includes('agent')) return `An agent started to work in ${listed(nearby)} in the meantime, and it can be at work on this one too. Look at it, and press once more.`
  const isNever = action === 'switch' && (where === 'in' || !isOne)
  if (!where || (sure.includes('agent') && !isNever)) return null
  return `An agent started to work here in the meantime. ${isNever ? "Wait until it's done." : 'Look at it, and press once more.'}`
}

const ask = (tone, title, text, more = {}) => ({ tone, title, text, moves: [], stays: [], confirm: null, ask: null, ...more })

/**
 * What to ask before something happens, or why it can't. Null when there's nothing to ask.
 * @param {{ action: string, isOne?: boolean, sure?: string[] }} asked `sure` is what somebody said yes to already. A
 *   doubt that came up since then is a new question.
 * @param {{ repo: string, to: string | null, remote?: string | null, standing: object }[]} items
 * @param {{ isTask: boolean, agentsAt: (folder: string) => 'in' | 'around' | null, nearby?: string[] }} how Whether an
 *   agent is at work in a folder, or in one around it. `nearby` are the repositories of a group where one is.
 */
export function questionFor({ action, isOne = false, sure = [] }, items, { isTask, agentsAt, nearby = [] }) {
  const again = (doubts, some = items) => ({ action, isOne, sure: [...sure, ...doubts], repos: some.map(({ repo, to, remote, standing }) => ({ repo, folder: standing.folder, mark: standing.mark, ...(to && { to }), ...(remote !== undefined && { remote }) })) })
  if (action === 'pull') {
    const ready = items.filter(({ standing }) => canPull(standing).state === 'ready')
    const isHere = ready.some(({ standing }) => agentsAt(standing.folder))
    const isNear = ready.length > 0 && nearby.length > 0 && asksNearby({ action, isOne })
    if (!(isHere || isNear) || sure.includes('agent')) return null
    return ask('warning', isHere ? AT_WORK : `An agent is at work in ${listed(nearby)}`, 'Pulling can change files that it has read already.', { confirm: 'Pull anyway', ask: again(['agent']) })
  }
  if (action !== 'switch') return null
  // Somebody can have said yes before there was an agent.
  const isNews = nearby.length > 0 && !sure.includes('agent')
  if (isOne) return questionForOne(items[0], { isTask, agentsAt, nearby, sure, again })

  const plan = items.map((item) => ({ ...item, ...switchOf(item.standing, item.to), tone: 'neutral' }))
  const [moves, stays] = ['ready', 'stays'].map((state) => plan.filter((item) => item.state === state))
  if (!moves.length) return ask('neutral', 'No repository can switch now', '', { stays: together(stays) })
  if (moves.some(({ standing }) => agentsAt(standing.folder))) return ask('warning', AT_WORK, "It doesn't expect other branches. Wait until it's done, or switch one repository at a time.")
  if (sure.includes('plan') && !isNews) return null
  const [to, ...others] = new Set(moves.map((item) => item.to))
  const where = others.length ? `their ${isTask ? '' : 'main '}branches` : to
  return ask('accent', `Switch ${plural(moves.length, 'repository', 'repositories')} to ${where}?`, nearby.length ? `An agent is at work in ${listed(nearby)}. It can be at work on ${moves.length > 1 ? 'these' : 'this one'} too, and doesn't expect other branches.` : '', {
    moves: moves.map((item) => ({ repo: item.repo, text: `${item.standing.branch ?? 'No branch'} → ${item.to}` })),
    stays: together(stays),
    confirm: 'Switch',
    ask: again(nearby.length ? ['plan', 'agent'] : ['plan'], moves)
  })
}

function questionForOne(item, { isTask, agentsAt, nearby, sure, again }) {
  const { repo, to, standing } = item
  // When it can't go there anyway, that's the answer.
  if (switchOf(standing, to, { isSure: true }).state !== 'ready') return null
  const where = agentsAt(standing.folder)
  if (where === 'in') return ask('warning', `An agent is at work in ${repo}`, "It doesn't expect another branch. Wait until it's done.")
  const doubts = [
    where && ['agent', "An agent is at work in this workspace, and it doesn't expect another branch."],
    !where && nearby.length > 0 && ['agent', `An agent is at work in ${listed(nearby)}. It can be at work on this one too, and doesn't expect another branch.`],
    isTask && standing.branch === standing.home && ['task', `This workspace is for ${standing.home}. What agents do in ${repo} from then on isn't on that branch.`],
    standing.added > 0 && ['files', `${plural(standing.added, "new file isn't", "new files aren't")} committed yet, and ${standing.added > 1 ? 'come' : 'comes'} along to ${to}.`]
  ].filter((doubt) => doubt && !sure.includes(doubt[0]))
  if (!doubts.length) return null
  return ask('warning', `Switch ${repo} to ${to}?`, doubts.map(([, text]) => text).join(' '), { confirm: 'Switch anyway', ask: again(doubts.map(([name]) => name)) })
}

// ---- What became of it -------------------------------------------------------------------------

const DOING = { fetch: 'Fetching', pull: 'Pulling', switch: 'Switching' }
const DID = { fetch: 'fetched', pull: 'updated', switch: 'switched' }
const TONES = { done: 'success', same: 'neutral', alone: 'neutral', stays: 'warning', failed: 'danger', unsure: 'danger', stopped: 'neutral' }

/** Nobody asked an agent yet to sum up what a pull brought. */
export const NO_SUMMARY = { state: 'none', problem: '' }

/** What the panel shows of what somebody started, while it's going on and after that. See `startJob`. */
export function jobView({ kind, at, total, doing, results: all, isRunning, isStopping, isEnding, summary = null }) {
  const results = all.map((result) => ({ ...result, repo: result.label ?? result.repo }))
  const called = total === 1 ? (results[0]?.repo ?? doing[0] ?? null) : null
  const only = called && (all[0]?.repo ?? called)
  const failed = all.filter(({ state }) => state === 'failed').map(({ repo, folder = null, branch = null }) => ({ repo, folder, branch }))
  const job = { kind, at, only, isRunning, isStopping, done: results.length, total, tone: 'accent', title: '', text: '', open: [], fine: [], failed: [], summary: !isRunning && broughtBy(results).length ? (summary ?? NO_SUMMARY) : null }
  if (isRunning) return { ...job, title: `${DOING[kind]} ${called ?? `${number(results.length)} of ${number(total)}`}`, text: isEnding ? 'Looking at them again' : only ? '' : listed(doing, 3) }
  if (only) return { ...job, ...lineFor(kind, results[0]), failed }

  const by = Map.groupBy(results, ({ state }) => state)
  const words = { done: DID[kind], same: kind === 'pull' ? 'had nothing new' : `didn't have to`, alone: 'not on a remote', stays: 'skipped', failed: 'failed', unsure: 'unclear', stopped: 'not started' }
  const open = [
    ...['unsure', 'failed', 'stays'].flatMap((state) => (by.get(state) ?? []).map((result) => ({ ...result, tone: TONES[state] }))),
    ...results.filter(({ trouble }) => trouble).map((result) => ({ ...result, tone: 'warning', text: result.trouble }))
  ]
  return {
    ...job,
    tone: ['danger', 'warning'].find((tone) => open.some((item) => item.tone === tone)) ?? (by.has('stopped') ? 'neutral' : 'success'),
    title: Object.keys(words).filter((state) => by.has(state)).map((state) => `${number(by.get(state).length)} ${words[state]}`).join(' · '),
    open: together(open),
    fine: (by.get('done') ?? []).filter(({ text }) => text).map(({ repo, text }) => ({ repo, text })).sort((a, b) => a.repo.localeCompare(b.repo, 'en')),
    failed
  }
}

/** The same for only one repository. */
function lineFor(kind, { repo, state, text, trouble }) {
  if (trouble) return { tone: 'warning', title: `${repo} was ${DID[kind]}, but something went wrong after that`, text: trouble }
  const title = {
    done: `${repo} was ${DID[kind]}`,
    same: kind === 'pull' ? `Nothing new for ${repo}` : `Nothing to do for ${repo}`,
    alone: `Nothing to ${kind} for ${repo}`,
    stays: `${repo} stays as it is`,
    failed: `Couldn't ${kind} ${repo}`,
    unsure: `Look at ${repo}`,
    stopped: `${repo} stays as it is`
  }[state]
  return { tone: TONES[state], title, text: text === 'Nothing new.' ? '' : text }
}
