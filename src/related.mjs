// The text that tells the readers of one pull request about the others in the same change. This only
// writes the text. An agent or a person puts it there.
import { listed } from './view.mjs'

const START = '<!-- monorepofy: related pull requests -->'
const END = '<!-- /monorepofy -->'

const nameOf = ({ pull }) => `${pull.repo}#${pull.number}`

/**
 * @param {object} change
 * @param {object} part The one whose pull request gets the text.
 * @param {Map<string, string>} visibility Who can see each repository: public, private or internal.
 * @returns {{ text: string, leftOut: string[] } | null} Null when there's nothing to tell.
 */
export function relatedTo(change, part, visibility) {
  // A guess isn't good enough to write it down where others read it.
  const known = change.parts.filter(({ how, pull }) => how === 'described' && pull && pull.state !== 'closed')
  if (!known.includes(part)) return null
  // It's about where the pull request is. The branch can come from somebody's own copy.
  const isPublic = ({ pull }) => visibility.get(pull.repo) === 'public'
  // Everybody can read a public one, so it never names what only some people know about. When nobody
  // knows who can read it, it counts as public.
  const isForSome = ['private', 'internal'].includes(visibility.get(part.pull.repo))
  const shown = isForSome ? known : known.filter((item) => item === part || isPublic(item))
  if (shown.length < 2) return null
  const leftOut = known.filter((item) => !shown.includes(item))
  const isOrdered = change.hasOrder && shown.some(({ step }) => step !== shown[0].step)
  // The title was written for people who know every part of it.
  const title = leftOut.length ? 'a change in several repositories' : change.title
  // Counted without the ones that aren't there. A gap would tell on them.
  const steps = [...new Set(shown.map(({ step }) => step))].sort((a, b) => a - b)
  const named = (item) => `${nameOf(item)}${item === part ? ' (this one)' : ''}`
  // GitHub counts the lines of a list itself, so the ones that can go at the same time share one.
  const items = isOrdered ? steps.map((step, index) => `${index + 1}. ${listed(shown.filter((item) => item.step === step).map(named), Infinity)}`) : shown.map((item) => `- ${named(item)}`)
  const text = [START, `Part of ${leftOut.length ? title : `**${escaped(title)}**`}. ${isOrdered ? 'Merge in this order:' : 'The pull requests belong together:'}`, '', ...items, END].join('\n')
  return { text, leftOut: leftOut.map(({ repo }) => repo) }
}

/** Nobody gets a message because of a title, and nothing in it becomes a link or a picture. */
const escaped = (text) => text.replace(/[\\`*_[\]<>#@!]/g, (sign) => (sign === '@' ? '@\u200b' : `\\${sign}`))
