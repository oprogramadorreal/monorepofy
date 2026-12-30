// The text that tells the readers of one pull request about the others in the same change. This only
// writes the text. An agent or a person puts it there.
import { isSamePull, listed, once, placed, pullsIn, reposOf } from './view.mjs'

const START = '<!-- monorepofy: related pull requests -->'
const END = '<!-- /monorepofy -->'

const nameOf = ({ pull }) => `${pull.repo}#${pull.number}`

/** The more people can read a repository, the higher. Internal ones are for everybody in the company. */
const READERS = { private: 1, internal: 2, public: 3 }

/**
 * @param {object} change
 * @param {object} part The one whose pull request gets the text.
 * @param {Map<string, string>} visibility Who can see each repository: public, private or internal.
 * @param {object[]} changes All of them. What goes in between can be in another one.
 * @returns {{ text: string, leftOut: string[], noOrder: string } | null} Null when there's nothing to tell. `leftOut`
 *   are the repositories that some of the readers don't know about, also the ones without a pull request. `noOrder` says
 *   why the text has no order although there is one.
 */
export function relatedTo(change, part, visibility, changes = [change]) {
  // A guess isn't good enough to write it down where others read it.
  const described = change.parts.filter(({ how }) => how === 'described')
  const known = described.filter(({ pull }) => pull && pull.state !== 'closed')
  if (!known.includes(part)) return null
  // It's about where the pull request is. The branch can come from somebody's own copy. When nobody knows who can
  // read this one, everybody can. And what nobody knows about another one is no reason to name it.
  const readers = READERS[visibility.get(part.pull.repo)] ?? READERS.public
  const isThis = (item) => isSamePull(item, part)
  const isForAll = (item) => isThis(item) || (READERS[visibility.get(item.pull?.repo ?? item.slug)] ?? READERS.private) >= readers
  const shown = pullsIn(known.filter(isForAll))
  if (shown.length < 2) return null
  const { steps, unsaid } = orderOf(shown, changes, isForAll)
  const leftOut = [...described, ...unsaid, ...change.moved].filter((item) => !isForAll(item))
  // Whoever reads an order goes by it. Without something that has to go in between, it would be wrong.
  const [missing, shared] = [once(unsaid), reposOf(steps.length > 1 ? steps.flat().filter(({ alsoIn, isMerged }) => alsoIn && !isMerged) : [])]
  const noOrder = [
    missing.length && `${placed(missing, 20)} ${missing.length > 1 ? 'have' : 'has'} to be merged before some of these and can't be in there`,
    shared.length && `${listed(shared, 20)} ${shared.length > 1 ? 'are' : 'is'} part of another project too, where something else can have to go first`
  ].filter(Boolean).join(', and ')
  const isOrdered = !noOrder && steps.length > 1
  // The title was written for the person, who knows every part of it. It's not for everybody, also not after somebody
  // took a part of it to another change.
  const title = readers < READERS.public && [...change.parts, ...change.moved].every(isForAll) ? change.title : null
  const named = (item) => `${nameOf(item)}${isThis(item) ? ' (this one)' : shown.includes(item) ? '' : ' (from another change)'}`
  // GitHub counts the lines of a list itself, so the ones that can go at the same time share one.
  const items = isOrdered ? steps.map((some, index) => `${index + 1}. ${listed(some.map(named), Infinity)}`) : shown.map((item) => `- ${named(item)}`)
  const text = [START, `Part of ${title ? `**${escaped(title)}**` : 'a change in several repositories'}. ${isOrdered ? 'Merge in this order:' : 'The pull requests belong together:'}`, '', ...items, END].join('\n')
  return { text, leftOut: reposOf(leftOut), noOrder }
}

/**
 * The order of some pull requests, with everything that has to go in between, whichever change that's in. What's merged
 * already doesn't have to be in there.
 * @param {object[]} shown The ones that the text is about.
 * @param {(part: object) => boolean} isForAll Whether every reader can know about it.
 * @returns {{ steps: object[][], unsaid: object[] }} In each step, the ones that can go at the same time. `unsaid` is
 *   what isn't in there: nobody opened a pull request, or it was closed, or not everybody can know about it.
 */
function orderOf(shown, changes, isForAll) {
  const everywhere = new Map(changes.flatMap((change) => change.parts.map((part) => [part.id, { change, part }])))
  const isOurs = (part) => shown.some((item) => everywhere.get(item.id)?.change === everywhere.get(part.id)?.change)
  const items = [...shown]
  const unsaid = new Map()
  const after = new Map()
  // The list gets longer on the way.
  for (const item of items) {
    const [firsts, seen] = [new Set(), new Set()]
    const look = ({ needs }) => {
      for (const { id, repo } of needs) {
        if (seen.has(id)) continue
        seen.add(id)
        const { part, change } = everywhere.get(id) ?? {}
        const known = part && items.find((other) => other.id === id || isSamePull(other, part))
        if (known) firsts.add(known)
        else if (part?.isMerged) look(part)
        else if (part?.how === 'described' && part.pull && part.pull.state !== 'closed' && isForAll(part)) {
          items.push(part)
          firsts.add(part)
        } else unsaid.set(id, { ...(part ?? { repo }), change: part && !isOurs(part) ? change.title : null })
      }
    }
    // It can be checked out twice.
    for (const { part } of everywhere.values()) if (part.id === item.id || isSamePull(part, item)) look(part)
    firsts.delete(item)
    after.set(item, firsts)
  }
  const steps = new Map()
  const stepOf = (item) => {
    if (!steps.has(item)) {
      steps.set(item, 1)
      steps.set(item, 1 + Math.max(0, ...[...after.get(item)].map(stepOf)))
    }
    return steps.get(item)
  }
  for (const item of items) stepOf(item)
  return { steps: [...Map.groupBy(items, (item) => steps.get(item))].sort(([a], [b]) => a - b).map(([, some]) => some), unsaid: [...unsaid.values()] }
}

/**
 * Reads the text again, from a pull request that somebody else opened. It can say anything, so this only tells what it says.
 * @returns {{ title: string | null, items: { name: string, step: number | null, isFromElsewhere: boolean }[] } | null}
 *   `name` is as in example/api#7. With `isFromElsewhere`, it belongs to another change and only has to go in between.
 */
export function readRelated(body) {
  // Where somebody edited it on GitHub's page, the lines end in another way.
  const text = body?.replaceAll('\r', '').split(START)[1]?.split(END)[0]
  if (!text) return null
  const title = text.match(/^Part of \*\*((?:\\.|[^\\*\n])+)\*\*\./m)?.[1].replace(/\\(.)/g, '$1').replaceAll('@\u200b', '@') ?? null
  const items = text.split('\n').flatMap((line) => {
    const [, number, names] = line.match(/^(?:(\d{1,3})\.|-) (.+)$/) ?? []
    return [...(names ?? '').matchAll(/([\w.-]+\/[\w.-]+#\d+)( \(from another change\))?/g)].map(([, name, other]) => ({ name, step: number ? Number(number) : null, isFromElsewhere: Boolean(other) }))
  })
  return items.length ? { title, items: items.slice(0, 100) } : null
}

/** Nobody gets a message because of a title, and nothing in it becomes a link or a picture. */
const escaped = (text) => text.replace(/[\\`*_[\]<>#@!]/g, (sign) => (sign === '@' ? '@\u200b' : `\\${sign}`))
