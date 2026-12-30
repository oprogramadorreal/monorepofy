// What waits for the person's review: pull requests that others opened. The ones that belong together are one change, and
// this says why, and what to know about each. Nobody here has seen how they were made, so all of it comes from GitHub.
import { readRelated } from './related.mjs'
import { LONG_LIVED } from './repository.mjs'
import { listed, number, plural } from './view.mjs'

/** Many people have branches with these names, so they say nothing. GitHub's page makes the second kind. */
const SAYS_NOTHING = new RegExp(`^(${LONG_LIVED.join('|')}|patch-\\d+)$`, 'i')

/** As in example/api#7. GitHub doesn't care about capitals. */
export const keyOf = ({ repo, number: id }) => `${repo}#${id}`.toLowerCase()

/**
 * Puts the pull requests of one change together. When its author linked them, that's what they say. Otherwise the same
 * branch name from the same author is a good guess. What somebody writes in theirs never adds one of another author.
 * @param {object[]} pulls See `askRequests`.
 * @returns {object[]} The changes, the newest first. The ID of one stays the same while its oldest pull request is there.
 */
export function changesIn(pulls) {
  const all = pulls.map((pull) => ({ ...pull, key: keyOf(pull), related: readRelated(pull.body) }))
  const elsewhere = new Map(all.map(({ key, related }) => [key, (related?.items ?? []).filter(({ isFromElsewhere }) => isFromElsewhere).map(({ name }) => name.toLowerCase())]))
  // What somebody says counts more than a guess.
  const isApart = (some, others) => some.some(({ key }) => others.some((other) => elsewhere.get(key).includes(other.key) || elsewhere.get(other.key).includes(key)))
  const byKey = new Map(all.map((pull) => [pull.key, pull]))
  const linksOf = ({ author, related }) => (related?.items ?? []).filter(({ isFromElsewhere }) => !isFromElsewhere).map(({ name }) => byKey.get(name.toLowerCase())).filter((other) => other?.author === author)
  const linked = joined(all.map((pull) => [pull]), all.map((pull) => [pull, ...linksOf(pull)]))
  const alike = [...Map.groupBy(all.filter(({ branch }) => !SAYS_NOTHING.test(branch)), ({ author, branch }) => `${author}\n${branch}`).values()]
  return joined(linked, alike, isApart).map((some) => changeOf(some, linked)).sort((a, b) => b.at - a.at)
}

/** Joins the groups that have something in common with one of the others, except the ones that are apart. */
function joined(groups, others, isApart = () => false) {
  let found = groups
  for (const other of others) {
    // The rest goes with the largest group that it can be in.
    const touched = found.filter((group) => group.some((item) => other.includes(item))).sort((a, b) => b.length - a.length)
    const together = []
    for (const group of touched) {
      const fitting = together.find((item) => !isApart(item, group))
      if (fitting) fitting.push(...group)
      else together.push([...group])
    }
    found = [...found.filter((group) => !touched.includes(group)), ...together]
  }
  return found
}

function changeOf(some, linked) {
  const lists = some.map(({ related }) => related).filter(Boolean).sort((a, b) => b.items.length - a.items.length)
  const steps = new Map((lists[0]?.items ?? []).map(({ name, step }) => [name.toLowerCase(), step]))
  const stepOf = ({ key }) => steps.get(key) ?? null
  const known = [...new Set(some.map(stepOf).filter(Boolean))].sort((a, b) => a - b)
  // What goes in between can be missing here, and nobody has to wonder about a gap.
  const pulls = some.map((pull) => ({ ...pull, step: known.length > 1 && stepOf(pull) ? known.indexOf(stepOf(pull)) + 1 : null }))
    .sort((a, b) => (a.step ?? Infinity) - (b.step ?? Infinity) || a.repo.localeCompare(b.repo, 'en') || a.number - b.number)
  const isLinked = pulls.length > 1 && linked.some((group) => group.length === some.length && group.includes(some[0]))
  const oldest = some.toSorted((a, b) => a.createdAt - b.createdAt || (a.key < b.key ? -1 : 1))[0]
  const kind = ['asked', 'assigned', 'team'].find((kind) => some.some((pull) => pull.kind === kind))
  const newest = some.filter((pull) => pull.kind === kind).sort((a, b) => b.ask.at - a.ask.at)[0]
  const titles = new Set(some.map(({ title }) => title))
  const others = new Set(lists.flatMap(({ items }) => items).filter(({ isFromElsewhere, name }) => !isFromElsewhere && !some.some(({ key }) => key === name.toLowerCase())).map(({ name }) => name))
  return {
    id: oldest.key,
    title: lists.find(({ title }) => title)?.title ?? (titles.size === 1 ? some[0].title : some[0].branch),
    author: some[0].author,
    by: newest.ask.by,
    at: newest.ask.at,
    kind,
    how: pulls.length === 1 ? 'alone' : isLinked ? 'linked' : 'name',
    hasOrder: pulls.some(({ step }) => step),
    others: [...others],
    pulls
  }
}

/** Whether it's for this person and nobody else. What a whole team was asked is only there to see. */
export const isForMe = ({ kind }) => kind !== 'team'

const nameOf = ({ here, repo }) => here?.name ?? repo.split('/')[1]
/** The repositories in the order to merge them. A comma is between the ones that can go at the same time. */
export function wayOf({ pulls, hasOrder }) {
  const names = (some) => [...new Set(some.map(nameOf))].join(', ')
  return hasOrder ? [...Map.groupBy(pulls, ({ step }) => step).values()].map(names).join(' → ') : names(pulls)
}

/** Whose work it is always shows: somebody else can have asked, and the agent is going to read it. */
const ofWhom = ({ by, author }) => (by === author ? '' : ` of what ${author} made`)
const WHO = {
  asked: (change) => `${change.by} asks for your review${ofWhom(change)}`,
  assigned: ({ author }) => `Assigned to you, made by ${author}`,
  team: (change) => `${change.by} asks your team for a review${ofWhom(change)}`
}
const WHY = { alone: () => '', linked: ({ author }) => `${author} linked these as one change.`, name: () => 'These only have an author and a branch name in common, so this is a guess. Leave out what doesn\'t belong.' }

function notesOf({ checks, hasConflicts, into, here }, hasPlace) {
  const notes = []
  if (!here) notes.push({ tone: 'warning', text: hasPlace ? "This repository isn't in the project, so an agent can't read it there" : "This repository isn't in Orca" })
  if (hasConflicts) notes.push({ tone: 'danger', text: `Conflicts with ${into}` })
  if (checks.state === 'failed') notes.push({ tone: 'danger', text: `Checks failed${checks.failed.length ? `: ${listed(checks.failed.map(({ name }) => name), 3)}` : ''}` })
  if (checks.state === 'running') notes.push({ tone: 'accent', text: 'Checks running' })
  if (checks.state === 'passed') notes.push({ tone: 'success', text: 'Checks passed' })
  return notes
}

/** What became of the last review that somebody started here, see `Inbox`. */
export function reviewOf({ pulls }, started, going) {
  const known = pulls.map((pull) => ({ pull, last: started.get(pull.key) })).filter(({ last }) => last)
  const last = known.map((item) => item.last).sort((a, b) => b.at - a.at)[0]
  const changed = known.filter(({ pull, last: { head } }) => pull.head !== head).map(({ pull }) => nameOf(pull))
  const added = pulls.filter(({ key }) => !started.has(key)).map(nameOf)
  const news = [changed.length && `${listed(changed)} changed since then.`, added.length && `${listed(added)} ${added.length > 1 ? "weren't" : "wasn't"} part of it.`]
  return {
    state: going?.doing ? 'starting' : last ? 'open' : 'none',
    doing: going?.doing ?? '',
    agent: last?.agent ?? '',
    at: last?.at ?? null,
    news: last ? news.filter(Boolean).join(' ') : '',
    problem: going?.problem ?? ''
  }
}

/** One change as the panel shows it. `place` is the workspace where an agent can read it, see `placeFor`. */
export function requestView(change, { place, started, going }) {
  const { id, title, at, how, kind, others, pulls } = change
  return {
    id,
    title,
    who: WHO[kind](change),
    at,
    way: pulls.length > 1 ? wayOf(change) : '',
    reason: WHY[how](change),
    also: others.length ? `Also part of it, but not waiting for you: ${listed(others, 6)}.` : '',
    place: place && { id: place.id, name: place.name, isHere: place.isHere },
    pulls: pulls.map((pull) => ({
      key: pull.key, repo: nameOf(pull), number: pull.number, url: pull.url, title: pull.title, step: pull.step, size: `${plural(pull.files, 'file')}, +${number(pull.added)} −${number(pull.removed)}`,
      isReadable: Boolean(pull.here), notes: notesOf(pull, Boolean(place))
    })),
    review: reviewOf(change, started, going)
  }
}

/** What to say about new ones: as little as possible, because it's in the way of something else. */
export function newsAbout(changes) {
  if (changes.length === 1) {
    const [change] = changes
    return { title: WHO[change.kind](change), body: `${change.title}${change.pulls.length > 1 ? `\n${plural(change.pulls.length, 'pull request')}: ${wayOf(change)}` : `\n${nameOf(change.pulls[0])} #${change.pulls[0].number}`}` }
  }
  return { title: `${changes.length} changes wait for your review`, body: listed(changes.map(({ title }) => title), 4) }
}
