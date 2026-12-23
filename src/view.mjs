// What people and agents read about the work: what each repository adds, what's missing, and what comes
// next. It's told what's known, and asks nobody.
import { closedTooSoon, isOpen, mergedTooSoon, missingFor, nextInOrder, obstacles, waitsFor } from './changes.mjs'
import { isRunning } from './collab.mjs'
import { isInside } from './paths.mjs'

/** The most files or branches in one list of the panel. The review page has them all. */
const LONGEST_LIST = 100

const number = (value) => value.toLocaleString('en-US')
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
const say = (tone, title, text = '', more = {}) => ({ tone, title, text, inSourceControl: false, links: [], ...more })
/** Where to do it. */
const inSourceControl = { inSourceControl: true }
const onGitHub = (parts) => ({ links: parts.filter(({ pull }) => pull).slice(0, 4).map((part) => ({ label: named(part), url: part.pull.url })) })
const named = ({ repo, pull }) => (pull ? `${repo} #${pull.number}` : repo)
const sum = (parts, count) => parts.reduce((total, part) => total + count(part), 0)
export const commitsIn = ({ commits, otherCommits }) => commits.length + otherCommits.length
/** The branch can have commits from before that aren't pushed either. */
const onlyHere = (part) => Math.min(part.notPushed ?? Infinity, commitsIn(part))

// ---- A whole change ----------------------------------------------------------------------------

/** The name that people know it by. Without anything better, that's its branch. */
export function titleOf(change, names = new Map()) {
  const { title, parts, place } = change
  if (title) return title
  if (change.task && place?.root) return names.get(place.root) ?? place.name
  const titles = new Set(parts.map(({ pull }) => pull?.title))
  const [only] = titles
  return (titles.size === 1 && only) || parts[0]?.branch || place?.name || 'Work without a name'
}

/** Agents that had a part in it, as far as anything says so. */
export const authorsOf = ({ by, run, parts }) => [...new Set([by, run?.lead, ...parts.flatMap(({ commits }) => commits.flatMap(({ agents }) => agents))].filter(Boolean))]

/** Why these are one change. Nobody has to believe it: the reason is there, and a guess says that it's one. */
export function reasonOf({ parts, by }) {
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
  return Object.keys(forSome).filter((how) => groups.has(how)).map((how) => forSome[how](groups.get(how).map(({ repo }) => repo))).join(' ')
}

/** What each thing in the way means for the person. The first ones have to be done in every repository. */
const EARLY = {
  uncommitted: (parts) => say('warning', `Commit what's left in ${listed(parts.map(({ repo }) => repo))}`, `${plural(sum(parts, ({ uncommitted }) => uncommitted), "file isn't", "files aren't")} in a commit yet.`, inSourceControl),
  'not-started': (parts) => say('neutral', `Nothing changed in ${listed(parts.map(({ repo }) => repo))} yet`, `${are(parts, "It's", "They're")} part of the plan. If that's not needed anymore, ask the agent to take ${are(parts, 'it', 'them')} out.`),
  'no-pull': (parts) => say('neutral', parts.length > 1 ? `Open ${parts.length} pull requests` : `Open a pull request for ${parts[0].repo}`, `${parts.length > 1 ? `For ${listed(parts.map(({ repo }) => repo))}. ` : ''}Do it in Source Control, or ask the agent.`, inSourceControl),
  closed: (parts) => say('neutral', `${listed(parts.map(named))} ${are(parts, 'was', 'were')} closed`, 'If the work goes on, it needs a new pull request.', onGitHub(parts)),
  'only-here': (parts) => say('warning', `Push ${listed(parts.map(({ repo }) => repo))}`, `${plural(sum(parts, onlyHere), 'commit is', 'commits are')} only on this computer. For a pull request, move ${sum(parts, onlyHere) > 1 ? 'them' : 'it'} to a branch first.`, inSourceControl),
  'not-pushed': (parts) => say('warning', `Push ${listed(parts.map(({ repo }) => repo))}`, `${plural(sum(parts, ({ notInPull }) => notInPull), "commit isn't", "commits aren't")} in the pull request yet.`, inSourceControl)
}
/** And these only when it's a repository's turn. Before that, its checks can fail because of what it waits for. */
const LATER = {
  conflicts: (parts) => say('danger', `Resolve the conflicts in ${listed(parts.map(named))}`),
  'checks-failed': (parts) => say('danger', `Checks failed in ${listed(parts.map(named))}`, failedChecks(parts)),
  'changes-requested': (parts) => say('warning', `Changes were requested in ${listed(parts.map(named))}`),
  'checks-running': (parts) => say('accent', `Checks are running in ${listed(parts.map(named))}`),
  'checks-unknown': (parts) => say('neutral', `No word from GitHub about the checks in ${listed(parts.map(named))}`, are(parts, 'Its page there can say more.', 'Their pages there can say more.')),
  'needs-review': (parts) => say('neutral', `${listed(parts.map(named))} ${are(parts, 'needs', 'need')} a review`),
  draft: (parts) => say('neutral', `${listed(parts.map(named))} ${are(parts, 'is a draft', 'are drafts')}`, `Mark ${are(parts, 'it', 'them')} as ready when you've read ${are(parts, 'it', 'them')}.`),
  behind: (parts) => say('neutral', `Update ${listed(parts.map(named))}`, `${are(parts, 'It needs', 'They need')} the newest commits from ${listed([...new Set(parts.map(({ into }) => into))])} first.`),
  blocked: (parts) => say('neutral', `GitHub won't merge ${listed(parts.map(named))} yet`, are(parts, 'Its page there says why.', 'Their pages there say why.')),
  'not-here': (parts) => say('neutral', `Fetch ${listed(parts.map(({ repo }) => repo))}`, are(parts, "The pull request has commits that aren't in this folder.", "Their pull requests have commits that aren't in these folders."), inSourceControl),
  'into-not-here': (parts) => say('neutral', `Fetch ${listed(parts.map(({ repo }) => repo))}`, `${are(parts, 'Its pull request goes', 'Their pull requests go')} into ${listed([...new Set(parts.map(({ into }) => into))])}. The newest commits there aren't on this computer yet.`, inSourceControl),
  unknown: (parts) => say('neutral', `GitHub is still looking at ${listed(parts.map(named))}`),
  'old-answer': (parts) => say('neutral', `No word from GitHub about ${listed(parts.map(named))}`, `${are(parts, 'It was', 'They were')} ready to merge when it last answered. That can have changed.`),
  asking: (parts) => say('neutral', `Asking GitHub about ${listed(parts.map(({ repo }) => repo))}`),
  'no-answer': (parts) => say('neutral', `No word from GitHub about ${listed(parts.map(({ repo }) => repo))}`, "So nobody knows whether there's a pull request."),
  'not-on-github': (parts) => say('neutral', `${listed(parts.map(({ repo }) => repo))} ${are(parts, "isn't", "aren't")} on GitHub`, are(parts, 'Look for its pull request where it is.', 'Look for their pull requests where they are.')),
  'no-remote': (parts) => say('neutral', `${listed(parts.map(({ repo }) => repo))} ${are(parts, 'has', 'have')} no remote`, 'The work is only on this computer.')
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
    return line.inSourceControl ? line : { ...line, ...onGitHub(these) }
  }
  return null
}

/** The one thing to do now, or to wait for. */
export function nextOf(change, now = Date.now()) {
  const { parts, run } = change
  const open = parts.filter(isOpen)
  const missed = parts.filter(({ isMissed }) => isMissed)
  if (!parts.length) return isRunning(run, now) ? runLine(run) : say('neutral', 'Nothing changed yet')
  if (!open.length && !missed.length) return finishedLine(parts)
  if (change.isUndecided) return say('warning', "The agents didn't agree", `They stopped after ${plural(run.rounds.length, 'round')}. The lead's tab has both sides, and you decide.`)
  const [early] = mergedTooSoon(change)
  if (early) {
    const missing = missingFor(early, parts)
    return say('warning', `${early.repo} was merged too soon`, `It needs ${listed(missing.map(({ repo }) => repo))}, which ${are(missing, "isn't", "aren't")} in yet.`, onGitHub(missing))
  }
  const [closed] = closedTooSoon(change)
  if (closed) {
    const waiting = open.filter(({ after }) => after.includes(closed.repo)).map(({ repo }) => repo)
    return say('warning', `${named(closed)} was closed`, `${listed(waiting)} ${are(waiting, 'needs', 'need')} it. Open it again, or ask the agent to describe ${listed(waiting)} without it.`, onGitHub([closed]))
  }
  const busy = open.find((part) => part.busy)
  if (busy) return say('warning', `${busy.repo} is in the middle of a ${busy.busy}`, busy.conflicts ? `${plural(busy.conflicts, 'file has', 'files have')} conflicts.` : '', inSourceControl)
  if (isRunning(run, now)) return runLine(run)
  if (missed.length) return missedLine(missed, parts)
  if (open.length === parts.length && open.every((part) => obstacles(part).includes('not-started'))) return say('neutral', 'Nothing changed yet', `The plan is to change ${listed(parts.map(({ repo }) => repo))}.`)
  return firstOf(EARLY, open) ?? firstOf(LATER, nextInOrder(change)) ?? mergeLine(change)
}

/** Whether the reviewers approved a commit of it, wherever that is now. */
const hasApproval = ({ approval }) => Boolean(approval?.commit)
/** Nothing of it is on this computer, and nobody knows of a pull request. */
const isGone = ({ isAway, head, pull }) => isAway && !head && !pull

/** Something that nobody finds, although others need it or somebody approved it. Merging the rest could be a mistake. */
function missedLine(missed, parts) {
  const approved = missed.filter(hasApproval)
  if (approved.length) return say('warning', `Can't find the approved work in ${listed(approved.map(({ repo }) => repo))} anymore`, 'Somebody deleted it or wrote it again.')
  const [{ repo, branch }] = missed
  const waiting = parts.filter(({ after }) => after.includes(repo)).map((part) => part.repo)
  const why = waiting.length ? `${listed(waiting)} ${are(waiting, 'needs', 'need')} it.` : "It's part of this change."
  return say('warning', `Can't find ${branch} in ${repo} anymore`, `${why} If it has another name now, or nobody needs it anymore, ask the agent to describe the change again.`)
}

/** The branch where some work ended up without a pull request. */
const landedOn = ({ isLoose, branch, into }) => (isLoose ? branch : into)

function finishedLine(parts) {
  const reposOf = (some) => listed(some.map(({ repo }) => repo))
  const [merged, closed, lost] = ['isMerged', 'isClosed', 'isLost'].map((is) => parts.filter((part) => part[is] && (is === 'isMerged' || !part.isMerged)))
  const isAll = !closed.length && !lost.length
  const hasLanded = merged.length > 0 && merged.every(({ pull }) => !pull)
  const more = lost.length ? ` Nobody knows what became of ${reposOf(lost)}.` : ''
  if (!merged.length) return say('neutral', 'Closed', `It wasn't merged.${more}`)
  if (closed.length) return say('neutral', 'Finished', `Merged in ${reposOf(merged)}. Closed in ${reposOf(closed)}.${more}`)
  const title = hasLanded ? `On ${listed([...new Set(merged.map(landedOn))])}` : 'Merged'
  return isAll ? say('success', title, parts.length > 1 ? 'In every repository.' : '') : say('neutral', title, `In ${reposOf(merged)}.${more}`)
}

function runLine({ rounds, maxRounds, lead, reviewers }) {
  const who = listed([...new Set(reviewers)])
  const last = rounds.at(-1)
  if (!last) return say('accent', `${lead ?? 'An agent'} is on it`, `${who} will review it.`)
  const round = `round ${last.number}${maxRounds ? ` of ${maxRounds}` : ''}`
  if (!last.result) return say('accent', `In review, ${round}`, `${who} ${are([...new Set(reviewers)], 'has', 'have')} the word.`)
  return say('accent', `Review ${round} is over`, last.result === 'blocked' ? `${who} found something. ${lead ?? 'The lead'} is next.` : `It didn't end with an approval. ${lead ?? 'The lead'} is next.`)
}

function mergeLine(change) {
  const { parts, hasOrder } = change
  const turn = nextInOrder(change)
  const others = parts.filter((part) => isOpen(part) && !turn.includes(part))
  const links = onGitHub(turn)
  // GitHub has nothing against it. But when there was a review, and it wasn't for exactly this, nothing is green.
  const tone = (approvalOf(change)?.tone ?? 'success') === 'success' ? 'success' : 'neutral'
  if (parts.length === 1) return say(tone, `${named(parts[0])} is ready to merge`, '', links)
  if (!hasOrder) return say(tone, `${listed(turn.map(named))} ${are(turn)} ready to merge`, turn.length > 1 ? 'Nobody said which one goes first.' : '', links)
  if (!others.length) return say(tone, `Merge ${listed(turn.map(named))} now`, `${are(turn, "It's", "They're")} the last step.`, links)
  const isFirst = !parts.some(({ isMerged }) => isMerged)
  const needed = turn.filter(({ repo }) => others.some((other) => waitsFor(other, parts).includes(repo)))
  const what = needed.length < turn.length ? listed(needed.map(({ repo }) => repo)) : are(turn, 'it', 'them')
  return say(tone, `Merge ${listed(turn.map(named))} ${isFirst ? 'first' : 'next'}`, `${listed(others.map(({ repo }) => repo))} ${are(others, 'waits', 'wait')} for ${what}.`, links)
}

/** What the approval of a review is worth now, or that there was none. */
export function approvalOf({ isApproved, isUndecided, run, parts }) {
  if (run?.status === 'needs-human' && !isUndecided) return say('warning', "The agents didn't agree", `They stopped after ${plural(run.rounds.length, 'round')} without an approval.`)
  if (!isApproved) return null
  const who = listed([...new Set(run.reviewers)])
  const those = (isIts) => parts.filter(isIts).map(({ repo }) => repo)
  const changed = those((part) => part.approval?.state === 'changed' && !isGone(part))
  const gone = those((part) => hasApproval(part) && isGone(part))
  const outside = those(({ approval }) => approval?.state === 'outside')
  const partial = those(({ approval }) => approval?.isPartial)
  const current = parts.filter(({ approval }) => approval?.state === 'current')
  const unpushed = current.filter(({ approval }) => !approval.isInPull).map(({ repo }) => repo)
  const unsure = current.filter((part) => !part.isIntoHere || (part.pull?.isOld && isOpen(part))).map(({ repo }) => repo)
  const more = [
    unpushed.length && `The pull ${are(unpushed, 'request', 'requests')} of ${listed(unpushed)} ${are(unpushed, "doesn't", "don't")} have all of it yet.`,
    partial.length && `${listed(partial)} ${are(partial, 'has', 'have')} earlier commits that aren't part of it.`,
    unsure.length && `${listed(unsure)} can have more than that.`,
    outside.length && `${listed(outside)} ${are(outside, "isn't", "aren't")} part of it.`
  ]
  const less = [
    changed.length && `${who} approved an older version of ${listed(changed)}.`,
    gone.length && `What ${who} approved in ${listed(gone)} isn't here anymore.`
  ]
  const [text, warning] = [more, less].map((some) => some.filter(Boolean).join(' '))
  if (warning) return say('warning', 'Changed after the approval', `${warning} ${text}`.trim())
  return say(text ? 'neutral' : 'success', `Approved by ${who}`, text || 'Exactly as it is now.')
}

// ---- One repository in a change ----------------------------------------------------------------

/** Merged is the only state that means that something is done. An open one can still have any problem. */
const PULL_STATES = { draft: ['Draft', 'neutral'], open: ['Open', 'neutral'], merged: ['Merged', 'success'], closed: ['Closed', 'danger'] }

/** What to know about one repository, the most urgent first. */
export function notesOf(part, parts) {
  const { pull, busy, github } = part
  const notes = []
  const add = (tone, text) => notes.push({ tone, text })
  if (part.problem) add('danger', part.problem)
  if (hasApproval(part) && isGone(part)) add('warning', "The approved work isn't here anymore")
  else if (part.isLost) add('warning', "Can't find this branch anymore")
  if (busy) add('warning', `In the middle of a ${busy}`)
  if (part.isMerged && waitsFor(part, parts).length) add('warning', `Merged before ${listed(waitsFor(part, parts))}`)
  if (part.uncommitted) add('warning', `${plural(part.uncommitted, 'file')} not committed`)
  if (part.fromBefore.length) add('neutral', `${plural(part.fromBefore.length, 'file')} from before the task left out`)
  if (pull) {
    // Without its commits, this is all that anybody can say about them here.
    if (part.isAway && !part.files.length && pull.files) add('neutral', `${plural(pull.files, 'file')} on GitHub, +${number(pull.added)} −${number(pull.removed)}`)
    for (const other of part.otherPulls) add('neutral', `#${other.number} into ${other.into} is open too`)
    if (part.notInPull) add('warning', `${plural(part.notInPull, 'commit')} not in the pull request`)
    if (part.notInPull === null && !part.isAway) add('neutral', "This computer hasn't seen what's in the pull request")
    if (part.onlyInPull) add('neutral', `${plural(part.onlyInPull, 'commit')} only in the pull request`)
    if (!part.isIntoHere && part.commits.length) add('neutral', `Can differ from the pull request, because the newest ${pull.into} isn't here yet`)
    if (isOpen(part)) {
      if (pull.hasConflicts) add('danger', `Conflicts with ${pull.into}`)
      add(...{ passed: ['success', 'Checks passed'], failed: ['danger', `Checks failed${pull.checks.failed.length ? `: ${listed(pull.checks.failed.map(({ name }) => name), 3)}` : ''}`], running: ['accent', 'Checks running'], waiting: ['neutral', 'No checks yet'], none: ['neutral', 'No checks'] }[pull.checks.state] ?? ['neutral', 'Checks unknown'])
      if (pull.review !== 'none') add(...{ approved: ['success', 'Approved on GitHub'], changes: ['danger', 'Changes requested'], required: ['warning', 'Needs a review'] }[pull.review])
    }
  } else if (part.isMerged) {
    add('success', `${part.isLoose && github !== 'local' ? 'Pushed to' : 'On'} ${landedOn(part)}`)
  } else if (part.isEmpty && !part.isAway) {
    add('neutral', 'Nothing changed yet')
  } else if (part.commits.length) {
    if (github === 'local') add('neutral', 'No remote')
    if (github === 'elsewhere') add('neutral', 'Not on GitHub')
    if (github === 'known' && part.pushed && part.notPushed) add('warning', `${plural(onlyHere(part), 'commit')} not pushed`)
    if (github === 'known' && !part.pushed) add('neutral', part.isFollowed ? 'Not pushed' : "Nobody here knows if it's pushed")
    if (part.notHere) add('neutral', `${plural(part.notHere, 'commit')} only on ${part.pushed.remote}`)
  }
  if (isOpen(part)) {
    const waiting = waitsFor(part, parts)
    if (waiting.length) add('neutral', `Waits for ${listed(waiting)}`)
  }
  if (part.approval?.state === 'changed' && !isGone(part)) add('warning', `Changed after the approval of ${part.approval.commit.slice(0, 7)}`)
  if (part.approval?.state === 'outside') add('neutral', 'Not part of the approval')
  const isAlone = !parts.some(({ how }) => how !== part.how)
  if (part.how === 'name' && !isAlone) add('neutral', 'Here because of its branch name')
  if (part.how === 'since' && !isAlone) add('neutral', 'Here because it changed since the task started')
  return notes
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
  return place?.root ? `In ${names.get(place.root) ?? place.name}` : 'In the original folder'
}

/** How much one repository or a whole change has. `seen` says which files somebody has already looked at. */
export function sizeOf(parts, seen = () => 'new') {
  const files = parts.flatMap((part) => part.files.map((file) => seen(part, file)))
  return {
    files: files.length,
    added: sum(parts, ({ files: all }) => sum(all, ({ added }) => added)),
    removed: sum(parts, ({ files: all }) => sum(all, ({ removed }) => removed)),
    viewed: files.filter((state) => state === 'viewed').length,
    changedAgain: files.filter((state) => state === 'changed').length
  }
}

export function partView(part, change, { seen, names, withFiles = false } = {}) {
  const { pull } = part
  const [label, tone] = PULL_STATES[pull?.state] ?? []
  return {
    id: part.id,
    repo: part.repo,
    about: part.about,
    step: change.hasOrder ? part.step : null,
    purpose: purposeOf(part, titleOf(change, names)),
    branch: part.branch,
    where: change.place ? '' : whereOf(part, names),
    size: sizeOf([part], seen),
    commits: commitsIn(part),
    pull: pull && { number: pull.number, url: pull.url, title: pull.title, label, tone },
    notes: notesOf(part, change.parts),
    ...(withFiles && {
      files: part.files.slice(0, LONGEST_LIST).map((file) => ({ path: file.path, status: file.status, added: file.added, removed: file.removed, seen: seen?.(part, file) ?? 'new', isLoose: Boolean(file.isLoose) })),
      moreFiles: Math.max(0, part.files.length - LONGEST_LIST)
    })
  }
}

/** One change, in a few lines. */
export function cardOf(change, { names, seen, now } = {}) {
  const { parts, place, isHere } = change
  return {
    id: change.id,
    title: titleOf(change, names),
    /** Once, when it's the same everywhere. */
    branch: new Set(parts.map(({ branch }) => branch)).size === 1 ? parts[0].branch : null,
    authors: authorsOf(change),
    repos: parts.map(({ repo }) => repo),
    way: wayOf(change),
    hasOrder: change.hasOrder,
    size: sizeOf(parts, seen),
    pulls: { all: parts.filter(({ pull }) => pull).length, merged: parts.filter(({ pull, isMerged }) => pull && isMerged).length },
    next: nextOf(change, now),
    approval: approvalOf(change),
    place: place?.root ? { root: place.root, name: names?.get(place.root) ?? place.name } : null,
    isHere,
    isFinished: change.isFinished,
    changedAt: change.changedAt
  }
}

/** The repositories in the order to merge them. A comma is between the ones that can go at the same time. */
function wayOf({ parts, hasOrder }) {
  const names = (some) => some.map(({ repo }) => repo).join(', ')
  return hasOrder ? [...Map.groupBy(parts, ({ step }) => step).values()].map(names).join(' → ') : names(parts)
}

export const detailOf = (change, context = {}) => ({
  ...cardOf(change, context),
  why: change.why ?? '',
  reason: reasonOf(change),
  untouched: change.untouched,
  parts: change.parts.map((part) => partView(part, change, { ...context, withFiles: true }))
})

/** Work that isn't on a branch of its own looks like a change with one repository, but nobody can review it as one yet. */
export function looseChange(part, here) {
  return {
    id: `loose:${part.id}`, task: null, title: null, why: null, by: null, parts: [{ ...part, what: null, after: [], how: 'loose', isMerged: false, isClosed: false, isLost: false, isMissed: false, approval: null, step: 1 }],
    hasOrder: false, isGuess: false, untouched: [], run: null, isApproved: false, isUndecided: false, isFinished: false, isHere: Boolean(part.place) && isInside(part.folder, here), place: part.place, changedAt: part.changedAt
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
  const context = { names, seen, now }
  // This workspace first, then what somebody touched last.
  const sorted = [...changes].sort((a, b) => Number(b.isHere) - Number(a.isHere) || (b.changedAt ?? 0) - (a.changedAt ?? 0))
  // Nobody knows whether something changed where there was a problem.
  const isBusy = new Set([...changes.flatMap(({ parts }) => parts), ...notOnABranch, ...found.problems].map(({ repo }) => repo))
  const open = wanted && findChange(found, wanted)
  return {
    project: { name: project.name, repos: project.repos.length, isTask: project.isTask, isMultiRepo: project.isMultiRepo },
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
 * Finds a change again. Its ID isn't the same anymore once an agent describes it, but the work in it is.
 * @param {{ id: string, parts?: string[] }} wanted
 */
export function findChange({ changes, notOnABranch, project }, { id, parts = [] }) {
  const all = [...changes, ...notOnABranch.map((part) => looseChange(part, project.here))]
  const same = all.find((change) => change.id === id)
  if (same) return same
  const shared = (change) => change.parts.filter((part) => parts.includes(part.id)).length
  const [best] = all.sort((a, b) => shared(b) - shared(a))
  return best && shared(best) ? best : null
}

/** How much isn't on a branch of its own in one repository, and where it is. */
export function looseText(part, names = new Map()) {
  const where = part.branch ? `on ${part.branch}` : 'without a branch'
  const what = [part.uncommitted && plural(part.uncommitted, 'file'), part.commits.length && plural(commitsIn(part), 'commit')].filter(Boolean)
  const place = part.place?.root ? `, in ${names.get(part.place.root) ?? part.place.name}` : ''
  return `${what.join(' and ')} ${where}${place}${part.isFromBefore ? ', from before the task' : ''}`
}
