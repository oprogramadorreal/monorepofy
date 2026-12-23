// The text that tells the readers of one pull request about the others in the same change. This only
// writes the text. An agent or a person puts it there.
import { isSamePull, listed, pullsIn, reposOf } from './view.mjs'

const START = '<!-- monorepofy: related pull requests -->'
const END = '<!-- /monorepofy -->'

const nameOf = ({ pull }) => `${pull.repo}#${pull.number}`

/** The more people can read a repository, the higher. Internal ones are for everybody in the company. */
const READERS = { private: 1, internal: 2, public: 3 }

/**
 * @param {object} change
 * @param {object} part The one whose pull request gets the text.
 * @param {Map<string, string>} visibility Who can see each repository: public, private or internal.
 * @returns {{ text: string, leftOut: string[] } | null} Null when there's nothing to tell. `leftOut` are the
 *   repositories that some of the readers don't know about, also the ones without a pull request.
 */
export function relatedTo(change, part, visibility) {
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
  const leftOut = described.filter((item) => !isForAll(item))
  const isOrdered = change.hasOrder && shown.some(({ step }) => step !== shown[0].step)
  // The title was written for the person, who knows every part of it. It's not for everybody.
  const title = readers < READERS.public && change.parts.every(isForAll) ? change.title : null
  // Counted without the ones that aren't there. A gap would tell on them.
  const steps = [...new Set(shown.map(({ step }) => step))].sort((a, b) => a - b)
  const named = (item) => `${nameOf(item)}${isThis(item) ? ' (this one)' : ''}`
  // GitHub counts the lines of a list itself, so the ones that can go at the same time share one.
  const items = isOrdered ? steps.map((step, index) => `${index + 1}. ${listed(shown.filter((item) => item.step === step).map(named), Infinity)}`) : shown.map((item) => `- ${named(item)}`)
  const text = [START, `Part of ${title ? `**${escaped(title)}**` : 'a change in several repositories'}. ${isOrdered ? 'Merge in this order:' : 'The pull requests belong together:'}`, '', ...items, END].join('\n')
  return { text, leftOut: reposOf(leftOut) }
}

/** Nobody gets a message because of a title, and nothing in it becomes a link or a picture. */
const escaped = (text) => text.replace(/[\\`*_[\]<>#@!]/g, (sign) => (sign === '@' ? '@\u200b' : `\\${sign}`))
