// What people and agents read about the work: what each repository adds, what's missing, and what comes
// next. It's told what's known, and asks nobody.
import { closedTooSoon, isAt, isGone, isHalfway, isOpen, isUnreadable, mergedTooSoon, missingFor, nextInOrder, obstacles, waitsFor } from './changes.mjs'
import { isRunning } from './collab.mjs'

/** The most files or branches in one list of the panel. The review page has them all. */
const LONGEST_LIST = 100
/** The most files in all lists of a change together, and the most repositories with such lists. Orca refuses a panel with too much in it. */
const MOST_LISTED = 250
const MOST_WITH_LISTS = 30

export const number = (value) => value.toLocaleString('en-US')
export const plural = (count, one, many = `${one}s`) => `${number(count)} ${count === 1 ? one : many}`

/** "api", "api and web", "api, web and docs". With many of them, only how many more. */
export function listed(names, most = 4) {
  if (names.length <= 1) return names[0] ?? ''
  const shown = names.length > most ? names.slice(0, most - 1) : names.slice(0, -1)
  const last = names.length > most ? `${names.length - shown.length} more` : names.at(-1)
  return `${shown.join(', ')} and ${last}`
}

/** The right word for one of them, or for several. */
const are = (names, one = 'is', many = 'are') => (names.length > 1 ? many : one)
const say = (tone, title, text = '', more = {}) => ({ tone, title, text, inSourceControl: false, places: [], links: [], ...more })
/**
 * Where to do it. `places` are the folders of the repositories that it's about: in a group, each one has a workspace of its
 * own. `away` are the ones that aren't checked out anywhere, see `nextIn`.
 */
const inSourceControl = { inSourceControl: true }
const withPlaces = (line, parts) => ({ ...line, places: parts.filter(({ folder, isCheckedOut, place }) => folder && isCheckedOut && !place?.elsewhere).slice(0, 4).map((part) => ({ repo: nameOf(part), root: part.folder })), away: parts.filter(({ isCheckedOut }) => !isCheckedOut) })
const onGitHub = (parts) => ({ links: parts.filter(({ pull }) => pull).slice(0, 4).map((part) => ({ label: named(part), url: part.pull.url })) })
/** A repository can be in a change twice, when somebody goes on with another branch. What makes the difference is in `twice`. */
export const nameOf = ({ repo, branch, pull, twice }) => (!twice ? repo : twice === 'pull' ? `${repo} #${pull.number}` : `${repo} ${branch ? `on ${branch}` : 'without a branch'}`)
const namesOf = (parts) => listed(parts.map(nameOf))
const named = (part) => (part.pull ? `${part.repo} #${part.pull.number}` : nameOf(part))
/** The names of their repositories, once each. */
export const reposOf = (parts) => [...new Set(parts.map(({ repo }) => repo))]
/** The parts with a pull request, once for each. It can be checked out twice. */
export const pullsIn = (parts) => parts.filter((part, index) => part.pull && !parts.slice(0, index).some((other) => isSamePull(part, other)))
export const isSamePull = ({ pull: a }, { pull: b }) => Boolean(a && b) && a.repo === b.repo && a.number === b.number
/** Where a pull request comes from. That doesn't have to be a remote here, and somebody can have deleted it. */
const sourceOf = ({ fromRemotes: [remote], from, branch }) => (remote ? `${remote}/${branch}` : from ? `${branch} in ${from}` : "a copy that's gone")
/** Git doesn't push everything to where its pull request comes from. */
const pushedElsewhere = ({ pushesTo, pull }, name = 'it', its = 'the pull request') => `Git pushes ${name} to ${pushesTo.remote}/${pushesTo.name}, but ${its} comes from ${sourceOf(pull)}`
/** The pull request from the branch that this one goes into, see `onwardFrom`. */
const further = ({ repo, pull: { onward } }) => ({ repo, pull: onward.pull })
const branchesOf = (parts) => listed([...new Set(parts.map(({ pull }) => pull.onward.name))])
/** How those ended. */
const endOf = (parts) => {
  const states = new Set(parts.map(({ pull }) => pull.onward.pull.state))
  return `${are(parts, 'was', 'were')} ${states.size > 1 ? 'merged or closed' : [...states][0]}`
}
/** For something in another change when nobody gave that one a name. */
const ANOTHER = Symbol('another change')
/**
 * The names of some parts, also of the ones that are in another change, which nobody finds in this one. The ones in the
 * same other change are together, and what's in this one comes last.
 */
export function placed(parts, most = 4) {
  const others = [...Map.groupBy(parts.filter(({ change }) => change), ({ change }) => change)].map(([change, some]) => ({ names: reposOf(some), where: change === ANOTHER ? ' in another change' : ` in “${change}”` }))
  const all = [...others, ...parts.filter(({ change }) => !change).map((part) => ({ names: [nameOf(part)], where: '' }))]
  const shown = all.length > most ? all.slice(0, most - 1) : all
  const more = all.slice(shown.length).flatMap(({ names }) => names).length
  const texts = [...shown.map(({ names, where }) => `${listed(names, most)}${where}`), more && `${more} more`].filter(Boolean)
  // Without the comma, the last one looks like a part of the change before it.
  return texts.length > 1 && shown.some(({ names }) => names.length > 1) ? `${texts.slice(0, -1).join(', ')}, and ${texts.at(-1)}` : listed(texts, Infinity)
}
/** Each of them only once, as in there. */
export const once = (parts) => parts.filter((part, index) => !part.change || parts.findIndex(({ change, repo }) => change === part.change && repo === part.repo) === index)
const sum = (parts, count) => parts.reduce((total, part) => total + count(part), 0)
export const commitsIn = ({ commits, otherCommits }) => commits.length + otherCommits.length
/** The branch can have commits from before that aren't pushed either. */
const onlyHere = (part) => Math.min(part.notPushed ?? Infinity, commitsIn(part))

// ---- A whole change ----------------------------------------------------------------------------

/** The name that people know it by. Without anything better, that's its branch. */
export function titleOf(change, names = new Map()) {
  const { title, parts, place, home } = change
  if (title) return title
  if (home?.root) return names.get(home.root) ?? home.name
  const titles = new Set(parts.map(({ pull }) => pull?.title))
  const [only] = titles
  return (titles.size === 1 && only) || parts[0]?.branch || place?.name || 'Work without a name'
}

/** Agents that had a part in it, as far as anything says so. */
export const authorsOf = ({ by, run, parts }) => [...new Set([by, run?.lead, ...parts.flatMap(({ commits }) => commits.flatMap(({ agents }) => agents))].filter(Boolean))]

/** What an agent described in this change first, and somebody in another one since then. */
export function movedText({ moved }) {
  return [...Map.groupBy(moved, ({ change }) => change)].map(([change, some]) => {
    const names = reposOf(some)
    return `${listed(names)} ${are(names, 'was', 'were')} in here too, until an agent described ${are(names, 'it', 'them')} in “${change}”.`
  }).join(' ')
}

/** Why these are one change, and where the rest of it is. Nobody has to believe it: the reason is there, and a guess says that it's one. */
export const reasonOf = (change) => [whyTogether(change), movedText(change)].filter(Boolean).join(' ')

function whyTogether({ parts, by }) {
  if (parts.length < 2) return ''
  const who = by ?? 'An agent'
  const groups = Map.groupBy(parts, ({ how }) => how)
  const forAll = {
    described: `${who} described them as one change.`,
    task: "They're in the same Orca workspace.",
    run: "They're from the same task of Adversarial Collab.",
    since: 'They changed in this folder since the task started, so this is a guess.',
    name: "They only have a branch name in common, so this is a guess."
  }
  if (groups.size === 1) return forAll[parts[0].how] ?? ''
  const forSome = {
    described: (names) => `${who} described ${listed(names)} as one change.`,
    task: (names) => `${listed(names)} ${are(names)} in the same Orca workspace.`,
    run: (names) => `${listed(names)} ${are(names)} from the same task of Adversarial Collab.`,
    since: (names) => `${listed(names)} changed in the same folder since the task started, so that's a guess.`,
    name: (names) => `${listed(names)} only ${are(names, 'has', 'have')} the branch name in common, so that's a guess.`
  }
  return Object.keys(forSome).filter((how) => groups.has(how)).map((how) => forSome[how](groups.get(how).map(nameOf))).join(' ')
}

/** What each thing in the way means for the person. The first ones have to be done in every repository. */
const EARLY = {
  uncommitted: (parts) => say('warning', `Commit what's left in ${namesOf(parts)}`, `${plural(sum(parts, ({ uncommitted }) => uncommitted), "file isn't", "files aren't")} in a commit yet.`, inSourceControl),
  'not-started': (parts) => say('neutral', `Nothing changed in ${namesOf(parts)} yet`, `${are(parts, "It's", "They're")} part of the plan. If that's not needed anymore, ask the agent to take ${are(parts, 'it', 'them')} out.`),
  'no-pull'(parts) {
    const isHere = parts.some(({ isAway }) => !isAway)
    return say('neutral', parts.length > 1 ? `Open ${parts.length} pull requests` : `Open a pull request for ${nameOf(parts[0])}`, `${parts.length > 1 ? `For ${namesOf(parts)}. ` : ''}Do it ${isHere ? 'in Source Control' : 'on GitHub'}, or ask the agent.`, isHere ? inSourceControl : {})
  },
  closed: (parts) => say('neutral', `${listed(parts.map(named))} ${are(parts, 'was', 'were')} closed`, 'If the work goes on, it needs a new pull request.', onGitHub(parts)),
  'only-here': (parts) => say('warning', `Push ${namesOf(parts)}`, `${plural(sum(parts, onlyHere), 'commit is', 'commits are')} only on this computer. For a pull request, move ${sum(parts, onlyHere) > 1 ? 'them' : 'it'} to a branch first.`, inSourceControl),
  'not-pushed': (parts) => say('warning', `Push ${namesOf(parts)}`, [`${plural(sum(parts, ({ notInPull }) => notInPull), "commit isn't", "commits aren't")} in the pull request yet.`, ...parts.filter(({ pushesTo }) => pushesTo).map((part) => `${pushedElsewhere(part, nameOf(part), named(part))}.`)].join(' '), inSourceControl)
}
/** And these only when it's a repository's turn. Before that, its checks can fail because of what it waits for. */
const LATER = {
  'into-over': (parts) => say('warning', `Change where ${listed(parts.map(named))} ${are(parts, 'goes', 'go')}`, `${are(parts, 'It goes', 'They go')} into ${branchesOf(parts)}, and ${listed(parts.map(further).map(named))} from there ${endOf(parts)} already. On ${are(parts, 'its page', 'their pages')}, choose ${parts[0].pull.onward.goal} instead.`),
  halfway: halfwayLine,
  conflicts: (parts) => say('danger', `Resolve the conflicts in ${listed(parts.map(named))}`),
  'checks-failed': (parts) => say('danger', `Checks failed in ${listed(parts.map(named))}`, failedChecks(parts)),
  'changes-requested': (parts) => say('warning', `Changes were requested in ${listed(parts.map(named))}`),
  'checks-running': (parts) => say('accent', `Checks are running in ${listed(parts.map(named))}`),
  'checks-unknown': (parts) => say('neutral', `No word from GitHub about the checks in ${listed(parts.map(named))}`, are(parts, 'Its page there can say more.', 'Their pages there can say more.')),
  'needs-review': (parts) => say('neutral', `${listed(parts.map(named))} ${are(parts, 'needs', 'need')} a review`),
  draft: (parts) => say('neutral', `${listed(parts.map(named))} ${are(parts, 'is a draft', 'are drafts')}`, `Mark ${are(parts, 'it', 'them')} as ready when you've read ${are(parts, 'it', 'them')}.`),
  behind: (parts) => say('neutral', `Update ${listed(parts.map(named))}`, `${are(parts, 'It needs', 'They need')} the newest commits from ${listed([...new Set(parts.map(({ into }) => into))])} first.`),
  blocked: (parts) => say('neutral', `GitHub won't merge ${listed(parts.map(named))} yet`, are(parts, 'Its page there says why.', 'Their pages there say why.')),
  'not-here': (parts) => say('neutral', `${parts.every(({ onlyInPull }) => onlyInPull) ? 'Pull' : 'Fetch'} ${namesOf(parts)}`, are(parts, "The pull request has commits that aren't in this folder.", "Their pull requests have commits that aren't in these folders."), inSourceControl),
  'into-not-here': (parts) => say('neutral', `Fetch ${namesOf(parts)}`, `${are(parts, 'Its pull request goes', 'Their pull requests go')} into ${listed([...new Set(parts.map(({ into }) => into))])}. The newest commits there aren't on this computer yet.`, inSourceControl),
  mixed: (parts) => say('neutral', `Look at ${listed(parts.map(named))} on GitHub`, `${are(parts, 'It', 'They')} and ${listed([...new Set(parts.map(({ into }) => into))])} have parts of each other, so what's new can look different there. Merging the newest ${listed([...new Set(parts.map(({ into }) => into))])} into ${are(parts, 'it', 'them')} makes that clear.`),
  unknown: (parts) => say('neutral', `GitHub is still looking at ${listed(parts.map(named))}`),
  'more-here'(parts) {
    const names = [...new Set(parts.flatMap(({ moreIn }) => moreIn))]
    return say('neutral', `Not everything here is in ${listed(parts.map(named))}`, `${listed(names)} can belong to ${are(parts, 'it', 'them')}, and ${are(names, 'has', 'have')} commits or files that aren't in there. If ${are(names, 'it does', 'they do')}, push them before you merge.`)
  },
  'old-answer': (parts) => say('neutral', `No word from GitHub about ${listed(parts.map(named))}`, `${are(parts, 'It was', 'They were')} ready to merge when it last answered. That can have changed.`),
  unreadable: (parts) => say('warning', `Git can't read ${namesOf(parts)}`, `Run git status in ${are(parts, 'it', 'them')} to see why.`),
  asking: (parts) => say('neutral', `Asking GitHub about ${namesOf(parts)}`),
  'no-answer': (parts) => say('neutral', `No word from GitHub about ${namesOf(parts)}`, "So nobody knows whether there's a pull request."),
  'not-on-github': (parts) => say('neutral', `${namesOf(parts)} ${are(parts, "isn't", "aren't")} on GitHub`, are(parts, 'Look for its pull request where it is.', 'Look for their pull requests where they are.')),
  'no-remote': (parts) => say('neutral', `${namesOf(parts)} ${are(parts, 'has', 'have')} no remote`, 'The work is only on this computer.'),
  'also-elsewhere': (parts) => say('neutral', `${listed(parts.map(named))} ${are(parts)} part of ${parts[0].alsoIn.where}`, `Look there before you merge ${are(parts, 'it', 'them')}. Something else can have to go first.`)
}

/** What was merged, but only into the branch of another pull request. */
function halfwayLine(parts) {
  const [waiting, late] = ['open', 'over'].map((state) => parts.filter(({ pull }) => pull.onward.state === state))
  const text = [
    waiting.length && `${listed(waiting.map(further).map(named))} ${are(waiting, 'has', 'have')} to be merged too.`,
    late.length && `${listed(late.map(further).map(named))} ${endOf(late)}${late.some(({ pull }) => pull.onward.pull.state === 'merged') ? ' before that' : ''}, so ${waiting.length ? namesOf(late) : are(late, 'it', 'they')} ${are(late, 'needs', 'need')} another pull request.`
  ]
  return say('neutral', `${listed(parts.map(named))} ${are(parts)} only in ${branchesOf(parts)}`, text.filter(Boolean).join(' '), onGitHub([...waiting.map(further), ...late]))
}

/** Where some of it goes when that isn't where work belongs in the end. GitHub calls these merged too. */
function asideText(parts, all) {
  if (!parts.length) return ''
  const isOnly = all.length === 1 && all[0] === parts[0]
  const verb = parts.every(({ isMerged }) => isMerged) ? 'went' : are(parts, 'goes', 'go')
  return `${isOnly ? 'It' : namesOf(parts)} ${verb} into ${branchesOf(parts)}, not into ${parts[0].pull.onward.goal}.`
}

function failedChecks(parts) {
  const names = [...new Set(parts.flatMap(({ pull }) => pull.checks.failed.map(({ name }) => name)))]
  return names.length ? `${listed(names, 3)}.` : ''
}

function firstOf(stages, parts) {
  const inWay = parts.map((part) => [part, obstacles(part)])
  for (const [name, words] of Object.entries(stages)) {
    const these = inWay.filter(([, found]) => found.includes(name)).map(([part]) => part)
    if (!these.length) continue
    const line = words(these)
    if (line.inSourceControl) return withPlaces(line, these)
    return line.links.length ? line : { ...line, ...onGitHub(these) }
  }
  return null
}

/** The one thing to do now, or to wait for. */
export function nextOf(change, now = Date.now()) {
  const { parts, run } = change
  const open = parts.filter(isOpen)
  const missed = parts.filter(({ isMissed }) => isMissed)
  if (!parts.length) return isRunning(run, now) ? runLine(change) : say('neutral', 'Nothing changed yet')
  if (change.isFinished) return finishedLine(change)
  if (change.isUndecided) return say('warning', "The agents didn't agree", `They stopped after ${plural(run.rounds.length, 'round')}. The lead's tab has both sides, and you decide.`)
  const [early] = mergedTooSoon(change)
  if (early) {
    const missing = once(missingFor(early, parts))
    return say('warning', `${nameOf(early)} was merged too soon`, `It needs ${placed(missing)}, which ${are(missing, "isn't", "aren't")} in yet.`, onGitHub(missing))
  }
  const [closed] = closedTooSoon(change)
  if (closed) {
    const waiting = open.filter(({ after }) => after.includes(closed.id)).map(nameOf)
    return say('warning', `${named(closed)} was closed`, `${listed(waiting)} ${are(waiting, 'needs', 'need')} it. Open it again, or ask the agent to describe ${listed(waiting)} without it.`, onGitHub([closed]))
  }
  const busy = open.find((part) => part.busy)
  if (busy) return withPlaces(say('warning', `${nameOf(busy)} is in the middle of a ${busy.busy}`, busy.conflicts ? `${plural(busy.conflicts, 'file has', 'files have')} conflicts.` : '', inSourceControl), [busy])
  if (isRunning(run, now)) return runLine(change)
  if (missed.length) return missedLine(missed, parts)
  if (open.length === parts.length && open.every((part) => obstacles(part).includes('not-started'))) return say('neutral', 'Nothing changed yet', `The plan is to change ${namesOf(parts)}.`)
  return firstOf(EARLY, open) ?? firstOf(LATER, nextInOrder(change)) ?? mergeLine(change, now)
}

/** Whether the reviewers approved a commit of it, wherever that is now. */
const hasApproval = ({ approval }) => Boolean(approval?.commit)

/** Something that nobody finds, although others need it or somebody approved it. Merging the rest could be a mistake. */
function missedLine(missed, parts) {
  const approved = missed.filter(hasApproval)
  if (approved.length) return say('warning', `Can't find the approved work in ${namesOf(approved)} anymore`, 'Somebody deleted it or wrote it again.')
  const [{ id, repo, branch }] = missed
  const waiting = parts.filter(({ after }) => after.includes(id)).map(nameOf)
  const why = waiting.length ? `${listed(waiting)} ${are(waiting, 'needs', 'need')} it.` : "It's part of this change."
  return say('warning', `Can't find ${branch} in ${repo} anymore`, `${why} If it has another name now, or nobody needs it anymore, ask the agent to describe the change again.`)
}

/** What somebody took to another change, and isn't merged there yet. */
const leftElsewhere = ({ moved }) => once(moved.filter(({ isMerged }) => !isMerged))

function finishedLine(change) {
  const { parts, moved } = change
  const [merged, closed, lost] = ['isMerged', 'isClosed', 'isLost'].map((is) => parts.filter((part) => part[is] && (is === 'isMerged' || !part.isMerged)))
  const hasLanded = merged.length > 0 && merged.every(({ pull }) => !pull)
  const rest = leftElsewhere(change)
  const aside = asideText([...merged, ...moved.filter(({ isMerged }) => isMerged)].filter(({ pull }) => pull?.onward), [...parts, ...moved])
  const more = [
    lost.length && `Nobody knows what became of ${namesOf(lost)}.`,
    aside,
    rest.length && `It's also about ${placed(rest)}, which ${are(rest, "isn't", "aren't")} merged yet.`
  ].filter(Boolean)
  const text = (...first) => [...first, ...more].filter(Boolean).join(' ')
  if (!merged.length) return say('neutral', 'Closed', text("It wasn't merged."))
  if (closed.length) return say('neutral', 'Finished', text(`Merged in ${namesOf(merged)}.`, `Closed in ${namesOf(closed)}.`))
  const title = hasLanded ? `On ${listed([...new Set(merged.map(({ into }) => into))])}` : 'Merged'
  const isAll = !lost.length && !rest.length
  return say(more.length ? 'neutral' : 'success', title, text(isAll ? parts.length > 1 && 'In every repository.' : (parts.length > 1 || lost.length > 0) && `In ${namesOf(merged)}.`))
}

function runLine({ rounds, run: { maxRounds, lead, reviewers } }) {
  const who = listed([...new Set(reviewers)])
  const last = rounds.at(-1)
  if (!last) return say('accent', `${lead ?? 'An agent'} is on it`, `${who} will review it.`)
  const round = `round ${last.number}${maxRounds ? ` of ${maxRounds}` : ''}`
  if (!last.result) return say('accent', `In review, ${round}`, `${who} ${are([...new Set(reviewers)], 'has', 'have')} the word.`)
  return say('accent', `Review ${round} is over`, last.result === 'blocked' ? `${who} found something. ${lead ?? 'The lead'} is next.` : `It didn't end with an approval. ${lead ?? 'The lead'} is next.`)
}

/** What waits for something in another change. */
function waitLine(waiting) {
  const first = waiting.flatMap(({ before }) => before)
  const lost = first.find(({ isLost }) => isLost)
  if (lost) {
    const names = waiting.filter(({ before }) => before.some(({ isLost, repo }) => isLost && repo === lost.repo)).map(nameOf)
    return say('warning', `Can't find ${lost.branch} in ${lost.repo} anymore`, `“${lost.change}” says that ${listed(names)} ${are(names, 'needs', 'need')} it. If that's over, ask the agent to take ${lost.repo} out of this change.`)
  }
  const names = reposOf(first)
  const text = `${are(names, "It's", "They're")} part of ${listed([...new Set(first.map(({ change }) => `“${change}”`))])}, and ${are(names, 'has', 'have')} to be merged first.`
  return say('neutral', `${listed(waiting.map(named))} ${are(waiting, 'waits', 'wait')} for ${listed(names)}`, text, onGitHub(first))
}

function mergeLine(change, now) {
  const { parts, hasOrder } = change
  const turn = nextInOrder(change)
  const others = parts.filter((part) => isOpen(part) && !turn.includes(part))
  const elsewhere = others.filter(({ before }) => before.length)
  if (!turn.length) return waitLine(elsewhere)
  const links = onGitHub(turn)
  const aside = asideText([...parts.filter((part) => part.pull?.onward && (part.isMerged || turn.includes(part))), ...turn.flatMap(({ mergedAside }) => mergedAside)], parts)
  // GitHub has nothing against it. But when there was a review, and it wasn't for exactly this, nothing is green.
  const tone = !aside && (approvalOf(change, now)?.tone ?? 'success') === 'success' ? 'success' : 'neutral'
  if (parts.length === 1) return say(tone, `${named(parts[0])} is ready to merge`, aside, links)
  const known = new Map()
  /** Whether it can go once these are in, and what comes after them. Many can wait for the same one, so it's asked once. */
  const isAfter = (part) => {
    if (!known.has(part)) known.set(part, waitsFor(part, parts).some((other) => turn.includes(other) || isAfter(other)))
    return known.get(part)
  }
  const [waiting, needed] = [others.filter(isAfter), turn.filter((part) => others.some((other) => waitsFor(other, parts).includes(part)))]
  const more = [...elsewhere.map((part) => `${nameOf(part)} ${waiting.includes(part) ? 'also waits' : 'waits'} for ${placed(part.before)}.`), aside]
  const withMore = (text) => [text, ...more].filter(Boolean).join(' ')
  if (!waiting.length && (!hasOrder || others.length)) return say(tone, `${listed(turn.map(named))} ${are(turn)} ready to merge`, withMore(turn.length > 1 && 'Nobody said which one goes first.'), links)
  if (!others.length) return say(tone, `Merge ${listed(turn.map(named))} now`, withMore(`${are(turn, "It's", "They're")} the last step${leftElsewhere(change).length ? ' here' : ''}.`), links)
  const isFirst = !parts.some(({ isMerged }) => isMerged)
  const what = needed.length < turn.length ? namesOf(needed) : are(turn, 'it', 'them')
  return say(tone, `Merge ${listed(turn.map(named))} ${isFirst ? 'first' : 'next'}`, withMore(`${namesOf(waiting)} ${are(waiting, 'waits', 'wait')} for ${what}.`), links)
}

/** What became of the rest that an approval was for, see `alsoFor` in a change. */
const REST = {
  changed: (names) => `, which ${are(names, 'has', 'have')} changed since`,
  unknown: () => ', which can have changed since',
  gone: (names) => `, which ${are(names, "isn't", "aren't")} here anymore`,
  same: () => ''
}

/** Where the approved version of some work is, when what's here or on GitHub is another one. */
function versionText(parts, who) {
  const names = parts.map(nameOf)
  const { where } = parts[0].approval
  if (!where) return `${who} approved an older version of ${listed(names)}.`
  const those = `The ${are(names, 'version', 'versions')} of ${listed(names)} that ${who} approved ${are(names)}`
  const pulls = are(names, 'the pull request', 'their pull requests')
  return where === 'here' ? `${those} here, and not what's in ${pulls}.` : `${those} ${where === 'pull' ? `in ${pulls}` : `on ${where}`}, and not what's here now.`
}

/** What the approval of a review is worth now, or that there was none. Or that it's still going on, when something else is more urgent. */
export function approvalOf(change, now = Date.now()) {
  const { isApproved, isUndecided, run, rounds, parts, alsoFor, elsewhere } = change
  if (run?.status === 'needs-human' && !isUndecided) return say('warning', "The agents didn't agree", `They stopped after ${plural(run.rounds.length, 'round')} without an approval.`)
  if (isRunning(run, now)) {
    const line = runLine(change)
    return nextOf(change, now).title === line.title ? null : line
  }
  // Nobody saw it, or the person has to decide first.
  if (!run || !rounds.length || isUndecided) return null
  const who = listed([...new Set(run.reviewers)])
  if (!isApproved && run.status === 'approved') return say('neutral', 'Not part of the approval', `${who} saw it in an earlier round, and then approved other work of the same task.`)
  if (!isApproved) return say('neutral', 'The review ended without an approval', `It stopped after ${plural(run.rounds.length, 'round')}.`)
  const those = (isIts) => parts.filter(isIts).map(nameOf)
  const unread = those((part) => hasApproval(part) && isUnreadable(part))
  const changed = parts.filter((part) => part.approval?.state === 'changed' && !isGone(part) && !isUnreadable(part))
  const gone = those((part) => hasApproval(part) && isGone(part))
  const outside = those(({ approval }) => approval?.state === 'outside')
  const partial = those(({ approval }) => approval?.isPartial)
  const current = parts.filter(({ approval }) => approval?.state === 'current')
  const unpushed = current.filter(({ approval }) => !approval.isInPull).map(nameOf)
  const unsure = current.filter((part) => !part.isIntoHere || part.approval.isUnsure || (part.pull?.isOld && isOpen(part))).map(nameOf)
  const smaller = current.filter(({ hasLess }) => hasLess).map(nameOf)
  const [same, ...rest] = ['same', 'changed', 'unknown', 'gone'].map((state) => {
    const some = once(alsoFor.filter((item) => item.state === state).map((item) => (state === 'gone' ? item : { ...item, change: item.change ?? ANOTHER })))
    return some.length && `It was also for ${placed(some)}${REST[state](some)}.`
  })
  const more = [
    unpushed.length && `The pull ${are(unpushed, 'request', 'requests')} of ${listed(unpushed)} ${are(unpushed, "doesn't", "don't")} have all of it yet.`,
    partial.length && `${listed(partial)} ${are(partial, 'has', 'have')} earlier commits that aren't part of it.`,
    unsure.length && `${listed(unsure)} can have more than that.`,
    smaller.length && `Here, ${listed(smaller)} ${are(smaller, 'has', 'have')} less than that.`,
    unread.length && `Git can't read ${listed(unread)}, so that can be different now.`,
    outside.length && `${listed(outside)} ${are(outside, "isn't", "aren't")} part of it.`,
    ...rest,
    elsewhere.length && `It was also for ${listed(elsewhere)}, which ${are(elsewhere, "isn't", "aren't")} in this project.`
  ]
  const less = [
    ...[...Map.groupBy(changed, ({ approval }) => approval.where).values()].map((some) => versionText(some, who)),
    gone.length && `What ${who} approved in ${listed(gone)} isn't here anymore.`
  ]
  const [text, warning] = [more, less].map((some) => some.filter(Boolean).join(' '))
  // That the rest is as it was is good to know, and no reason for a doubt.
  const withSame = (...said) => [...said, same].filter(Boolean).join(' ')
  if (warning) return say('warning', 'Changed after the approval', withSame(warning, text))
  return say(text ? 'neutral' : 'success', `Approved by ${who}`, withSame(text || 'Exactly as it is now.'))
}

// ---- One repository in a change ----------------------------------------------------------------

/** Merged is the only state that means that something is done. An open one can still have any problem. */
const PULL_STATES = { draft: ['Draft', 'neutral'], open: ['Open', 'neutral'], merged: ['Merged', 'success'], closed: ['Closed', 'danger'] }

export function pullView(pull) {
  const [label, tone] = PULL_STATES[pull.state] ?? []
  return { number: pull.number, url: pull.url, title: pull.title, label, tone: isHalfway(pull) ? 'neutral' : tone }
}

/** What to know about one repository, the most urgent first. With `isListed`, the files that aren't committed are right below. */
export function notesOf(part, parts, { isListed = false } = {}) {
  const { pull, busy, github } = part
  const notes = []
  const add = (tone, text) => notes.push({ tone, text })
  if (part.problem) add('danger', part.problem)
  if (isUnreadable(part)) add('danger', "Git can't read this repository")
  if (hasApproval(part) && isGone(part)) add('warning', "The approved work isn't here anymore")
  else if (part.isLost) add('warning', "Can't find this branch anymore")
  if (busy) add('warning', `In the middle of a ${busy}`)
  const waiting = [...waitsFor(part, parts), ...part.before]
  if (part.isMerged && waiting.length) add('warning', `Merged before ${placed(waiting)}`)
  if (part.uncommitted && !isListed) add('warning', `${plural(part.uncommitted, 'file')} not committed`)
  if (part.fromBefore.length) add('neutral', `${plural(part.fromBefore.length, 'file')} from before the task left out`)
  if (pull) {
    // Without its commits, this is all that anybody can say about them here.
    if (part.isAway && !part.files.length && pull.files) add('neutral', `${plural(pull.files, 'file')} on GitHub, +${number(pull.added)} −${number(pull.removed)}`)
    if (pull.onward) add(...onwardNote(pull))
    for (const other of part.otherPulls) add('neutral', `#${other.number} into ${other.into} is open too`)
    // With a place there, that's what the panel says anyway.
    if (part.alsoIn?.how === 'described') add('neutral', `An agent described this in ${part.alsoIn.where} too`)
    if (part.alsoIn?.how === 'task') add('neutral', `A task in ${part.alsoIn.where} is about this too`)
    if (part.notInPull) add('warning', `${plural(part.notInPull, 'commit')} not in the pull request`)
    if (part.notInPull && part.pushesTo) add('warning', pushedElsewhere(part))
    if (part.moreIn.length) add('neutral', `${listed(part.moreIn)} can belong to it, and ${are(part.moreIn, 'has', 'have')} commits or files that aren't in there`)
    // After the merge, everybody gets that from the other branch.
    if (pull.state !== 'merged' && part.notInPull === null && !part.isAway) add('neutral', "This computer hasn't seen what's in the pull request")
    if (pull.state !== 'merged' && part.onlyInPull) add('neutral', `${plural(part.onlyInPull, 'commit')} only in the pull request`)
    if (part.isMixed) add('neutral', `Can look different on GitHub, because it and ${pull.into} have parts of each other`)
    else if (!part.isIntoHere && part.commits.length) add('neutral', `Can differ from the pull request, because the newest ${pull.into} isn't here yet`)
    if (pull.state === 'open' || pull.state === 'draft') {
      if (pull.hasConflicts) add('danger', `Conflicts with ${pull.into}`)
      add(...{ passed: ['success', 'Checks passed'], failed: ['danger', `Checks failed${pull.checks.failed.length ? `: ${listed(pull.checks.failed.map(({ name }) => name), 3)}` : ''}`], running: ['accent', 'Checks running'], waiting: ['neutral', 'No checks yet'], none: ['neutral', 'No checks'] }[pull.checks.state] ?? ['neutral', 'Checks unknown'])
      if (pull.review !== 'none') add(...{ approved: ['success', 'Approved on GitHub'], changes: ['danger', 'Changes requested'], required: ['warning', 'Needs a review'] }[pull.review])
    }
  } else if (part.isMerged) {
    add('success', `${part.isLoose && github !== 'local' ? 'Pushed to' : 'On'} ${part.into}`)
  } else if (part.isEmpty && !part.isAway) {
    add('neutral', 'Nothing changed yet')
  } else if (part.commits.length) {
    if (github === 'local') add('neutral', 'No remote')
    if (github === 'elsewhere') add('neutral', 'Not on GitHub')
    if (part.isAway && part.pushed) add('neutral', `Only on ${part.pushed.remote}/${part.pushed.name}`)
    if (github === 'known' && part.pushed && part.notPushed) add('warning', `${plural(onlyHere(part), 'commit')} not pushed`)
    if (github === 'known' && !part.pushed) add('neutral', part.isFollowed ? 'Not pushed' : "Nobody here knows if it's pushed")
    if (part.notHere) add('neutral', `${plural(part.notHere, 'commit')} only on ${part.pushed.remote}`)
  }
  if (isOpen(part) && waiting.length) add('neutral', `Waits for ${placed(waiting)}`)
  if (part.approval?.state === 'changed' && !isGone(part) && !isUnreadable(part)) add('warning', `Changed after the approval of ${part.approval.commit.slice(0, 7)}`)
  if (part.approval?.state === 'outside') add('neutral', 'Not part of the approval')
  const isAlone = !parts.some(({ how }) => how !== part.how)
  if (part.how === 'name' && !isAlone) add('neutral', 'Here because of its branch name')
  if (part.how === 'since' && !isAlone) add('neutral', 'Here because it changed since the task started')
  return notes
}

/** What to know about a pull request that goes into the branch of another one, or did. */
function onwardNote({ state, onward: { name, goal, pull: next, state: its } }) {
  const isMerged = state === 'merged'
  if (its === 'open') return ['neutral', isMerged ? `Only in ${name} until #${next.number} is merged too` : `Goes into ${name}, the branch of #${next.number}`]
  if (its === 'unknown') return ['neutral', `${isMerged ? 'Merged' : 'Goes'} into ${name}, not into ${goal}`]
  const end = `#${next.number} from there was ${next.state}`
  return isMerged ? ['neutral', `Only in ${name}, and ${end}${next.state === 'merged' ? ' before that' : ''}`] : ['warning', `Goes into ${name}, and ${end} already`]
}

/**
 * What it adds. An agent's own words are best, then the pull request's. The first commit usually says
 * more than the ones that came after it, when it's still in the list.
 */
export const purposeOf = ({ what, pull, commits, otherCommits }, title) => [what, pull?.title, !otherCommits.length && commits.at(-1)?.title].find((text) => text && text !== title) ?? ''

export function whereOf({ place, isAway, isAside, isLost, isOver, task }, names = new Map()) {
  if (isAside) return 'On GitHub'
  // It has no place of its own anymore.
  if (isLost || (isOver && !task)) return ''
  if (isAway) return 'Not on this computer'
  if (!place) return 'Not checked out'
  if (place.elsewhere) return `In ${place.elsewhere}`
  return place.root ? `In ${names.get(place.root) ?? place.name}` : 'In the original folder'
}

/** How much one repository or a whole change has. `seen` says which files somebody has already looked at. */
export const sizeOf = (parts, seen = () => 'new') => totalOf(parts.flatMap(({ files }) => files), parts.flatMap((part) => part.files.map((file) => seen(part, file))))
const totalOf = (files, states) => ({
  files: files.length,
  added: sum(files, ({ added }) => added),
  removed: sum(files, ({ removed }) => removed),
  viewed: states.filter((state) => state === 'viewed').length,
  changedAgain: states.filter((state) => state === 'changed').length
})

/** How many files of a repository aren't committed, as its list has them. */
const looseIn = ({ loose, uncommitted }) => loose?.length ?? uncommitted

/** How many files each list of a change can have. Short lists leave their room to the long ones. */
function roomIn(parts) {
  if (parts.length > MOST_WITH_LISTS) return 0
  const lengths = parts.flatMap(({ loose, inCommits }) => [loose, inCommits].map((files) => Math.min(files?.length ?? 0, LONGEST_LIST))).sort((a, b) => a - b)
  let room = MOST_LISTED
  for (const [index, length] of lengths.entries()) {
    const share = Math.floor(room / (lengths.length - index))
    if (length > share) return share
    room -= length
  }
  return LONGEST_LIST
}

/** One half of what a repository adds: what's committed, or what isn't. The same file can be in both, with other lines. */
function halfOf(part, way, most, seen = () => 'new') {
  const files = part[way === 'loose' ? 'loose' : 'inCommits']
  const states = (files ?? []).map((file) => seen(part, file, way))
  return {
    size: totalOf(files ?? [], states),
    files: (files ?? []).slice(0, most).map(({ path, status, added, removed, isUndone }, index) => ({ path, status: isUndone ? 'undone' : status, added, removed, seen: states[index] })),
    more: Math.max(0, (files ?? []).length - most),
    problem: files ? '' : `Git can't compare ${plural(part.uncommitted, 'file')} with the last commit.`
  }
}

export function partView(part, change, { seen, names, project = null, most = 0 } = {}) {
  /** In a group, each repository is in a workspace of its own. */
  const isInGroup = project?.isGroup && part.isCheckedOut && part.place && !part.place.elsewhere
  return {
    id: part.id,
    repo: part.repo,
    about: part.about,
    step: change.hasOrder ? part.step : null,
    purpose: purposeOf(part, titleOf(change, names)),
    branch: part.branch,
    where: change.place ? '' : isInGroup && isAt(part, project) ? 'In this workspace' : whereOf(part, names),
    /** The folder of its own workspace, when that isn't the one that's open. */
    root: isInGroup && !isAt(part, project) ? part.folder : null,
    size: sizeOf([part], seen),
    commits: commitsIn(part),
    pull: part.pull && pullView(part.pull),
    notes: notesOf(part, change.parts, { isListed: most > 0 }),
    ...(most && { loose: halfOf(part, 'loose', most, seen), committed: halfOf(part, 'committed', most, seen) })
  }
}

/** The next step as the panel shows it. Orca's Source Control only knows the workspace that's open. */
function nextIn({ away = [], places, ...next }, place, project) {
  const isHere = next.inSourceControl && !place?.elsewhere
  if (!project?.isGroup) return { ...next, inSourceControl: isHere, places: [] }
  const lost = isHere && away.length ? `${listed(away.map(({ repo, branch }) => `${branch} in ${repo}`))} ${are(away, "isn't", "aren't")} checked out anywhere, so make a workspace with ${are(away, 'it', 'them')} first.` : ''
  return { ...next, text: [next.text, lost].filter(Boolean).join(' '), inSourceControl: isHere && places.length > 0, places }
}

/** One change, in a few lines. */
export function cardOf(change, { names, seen, now, project = null } = {}) {
  const { parts, place, isHere } = change
  return {
    id: change.id,
    title: titleOf(change, names),
    /** Once, when it's the same everywhere. */
    branch: new Set(parts.map(({ branch }) => branch)).size === 1 ? parts[0].branch : null,
    authors: authorsOf(change),
    repos: reposOf(parts),
    way: wayOf(change),
    hasOrder: change.hasOrder,
    size: sizeOf(parts, seen),
    uncommitted: sum(parts, looseIn),
    pulls: { all: pullsIn(parts).length, merged: pullsIn(parts).filter(({ isMerged }) => isMerged).length },
    next: nextIn(nextOf(change, now), place, project),
    approval: approvalOf(change, now),
    place: place?.root ? { root: place.root, name: names?.get(place.root) ?? place.name } : null,
    elsewhere: place?.elsewhere ?? null,
    isHere,
    isFinished: change.isFinished,
    changedAt: change.changedAt
  }
}

/** The repositories in the order to merge them. A comma is between the ones that can go at the same time. */
function wayOf({ parts, hasOrder }) {
  const names = (some) => reposOf(some).join(', ')
  return hasOrder ? [...Map.groupBy(parts, ({ step }) => step).values()].map(names).join(' → ') : names(parts)
}

export function detailOf(change, context = {}) {
  const most = roomIn(change.parts)
  return {
    ...cardOf(change, context),
    why: change.why ?? '',
    reason: reasonOf(change),
    untouched: change.untouched,
    parts: change.parts.map((part) => partView(part, change, { ...context, most }))
  }
}

/** Work that isn't on a branch of its own looks like a change with one repository, but nobody can review it as one yet. */
export function looseChange(part, project) {
  return {
    id: `loose:${part.id}`, task: null, title: null, why: null, by: null, parts: [{ ...part, what: null, needs: [], after: [], before: [], mergedAside: [], how: 'loose', twice: null, isMerged: false, isClosed: false, isLost: false, isMissed: false, approval: null, step: 1 }],
    hasOrder: false, isGuess: false, untouched: [], moved: [], run: null, rounds: [], isApproved: false, alsoFor: [], elsewhere: [], isUndecided: false, isFinished: false, isHere: isAt(part, project), place: part.place, changedAt: part.changedAt
  }
}

/**
 * Everything the panel shows.
 * @param {object} found What a session knows.
 * @param {{ open?: { id: string, parts?: string[] } | null, names?: { get(root: string): string | undefined }, seen?: (part: object, file: object) => string, now?: number }} context
 *   `names` is what Orca calls each workspace, by its folder.
 */
export function viewOf(found, { open: wanted = null, names = new Map(), seen, now = Date.now() } = {}) {
  const { project, changes, notOnABranch, older, github } = found
  const context = { names, seen, now, project }
  // This workspace first, then what somebody touched last.
  const sorted = [...changes].sort((a, b) => Number(b.isHere) - Number(a.isHere) || (b.changedAt ?? 0) - (a.changedAt ?? 0))
  // Nobody knows whether something changed where there was a problem.
  const isBusy = new Set([...changes.flatMap(({ parts }) => parts), ...notOnABranch, ...found.problems].map(({ repo }) => repo))
  const open = wanted && findChange(found, wanted)
  return {
    project: { name: project.name, repos: project.repos.length, isTask: project.isTask, isMultiRepo: project.isMultiRepo },
    group: project.group ? groupView(project.group) : null,
    changes: sorted.filter(({ isFinished }) => !isFinished).map((change) => cardOf(change, context)),
    finished: sorted.filter(({ isFinished }) => isFinished).map((change) => cardOf(change, context)),
    loose: notOnABranch.map((part) => ({ id: `loose:${part.id}`, repo: part.repo, text: looseText(part, names), size: sizeOf([part], seen) })),
    waiting: found.looseRuns.filter((run) => isRunning(run, now)).map(({ id, title, lead, createdAt }) => ({ id, title, text: `${lead ?? 'An agent'} is on it. Nothing to see yet.`, at: createdAt })),
    quiet: project.repos.map(({ name }) => name).filter((name) => !isBusy.has(name)),
    older: older.map(({ repo, branch, date }) => ({ repo, branch, at: date })).sort((a, b) => b.at - a.at).slice(0, LONGEST_LIST),
    leftOut: project.leftOut,
    problems: [...new Set(found.problems.map(({ text }) => text))],
    github: { at: github.at, problem: github.problem, missing: github.missing, isUsed: github.isUsed },
    detail: open ? detailOf(open, context) : null,
    at: found.at
  }
}

/**
 * What to know about a group in Orca's sidebar, and why it's one project or not. Nobody has to believe it: the person can
 * say something else.
 */
export function groupView({ id, mark, names, mine, folder, isTogether, said, strangers }) {
  const others = names.filter((name) => name !== mine)
  const home = folder?.split(/[\\/]/).at(-1)
  const doubt = strangers.length
    ? `${listed(strangers)} ${are(strangers)} in the same folder and ${are(strangers, "isn't", "aren't")} in the group, so nobody can tell.`
    : "They don't have a folder of their own, so nobody can tell."
  const why = {
    together: "They're in one group in Orca's sidebar, and you said that they belong together.",
    apart: `You chose to keep ${listed([mine, ...others])} separate. They're in the same group in Orca's sidebar.`
  }[said] ?? (isTogether ? `They're in one group in Orca's sidebar, and have the folder ${home} for themselves.` : `They're in one group in Orca's sidebar. That can be for one project, or for several that have nothing to do with each other. ${doubt}`)
  return { id, mark, mine, names, isTogether, isAsked: !isTogether && said === null, why }
}

/**
 * Finds a change again. Its ID isn't the same anymore once an agent describes it, but the work in it is.
 * @param {{ id: string, parts?: string[] }} wanted
 */
export function findChange({ changes, notOnABranch, project }, { id, parts = [] }) {
  const all = [...changes, ...notOnABranch.map((part) => looseChange(part, project))]
  const same = all.find((change) => change.id === id)
  if (same) return same
  const shared = (change) => change.parts.filter((part) => parts.includes(part.id)).length
  const [best] = all.sort((a, b) => shared(b) - shared(a))
  return best && shared(best) ? best : null
}

/** How much isn't on a branch of its own in one repository, and where it is. */
export function looseText(part, names = new Map()) {
  const where = part.branch ? `on ${part.branch}` : 'without a branch'
  const what = [part.uncommitted && `${plural(part.uncommitted, 'file')} not committed`, part.commits.length && plural(commitsIn(part), 'commit')].filter(Boolean)
  const { root, name, elsewhere } = part.place ?? {}
  const place = elsewhere ?? (root ? (names.get(root) ?? name) : null)
  return `${what.join(' and ')} ${where}${place ? `, in ${place}` : ''}${part.isFromBefore ? ', from before the task' : ''}`
}
