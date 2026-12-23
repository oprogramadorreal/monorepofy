// What an agent reads about the work in a project. It's the same as in the panel, as plain text.
import { isInside } from './paths.mjs'
import { Problem } from './problem.mjs'
import { relatedTo } from './related.mjs'
import { cardOf, detailOf, listed, looseText, plural } from './view.mjs'

/** Everything after this is only a number. Agents pay for each word. */
const MOST_FILES = 8
const MOST_CHANGES = 12

const line = ({ title, text }) => `${title}${/[.!?]$/.test(title) ? '' : '.'}${text ? ` ${text}` : ''}`
const block = (title, lines) => (lines.length ? [`## ${title}`, ...lines, ''].join('\n') : null)

/** Whether it's what somebody works on right here. The original folder also has branches that aren't checked out. */
const isIn = (change, { here, isTask }) => change.isHere && (isTask || change.parts.some((part) => part.isCheckedOut && isInside(part.folder, here)))

/** Everything that's going on, the work in this folder first. */
export function report({ project, changes, notOnABranch, looseRuns, github, problems }) {
  const open = changes.filter(({ isFinished }) => !isFinished)
  const here = open.filter((change) => isIn(change, project))
  const others = open.filter((change) => !here.includes(change)).sort((a, b) => (b.changedAt ?? 0) - (a.changedAt ?? 0))
  const finished = changes.filter(({ isFinished }) => isFinished)
  const busy = new Set([...open.flatMap(({ parts }) => parts), ...notOnABranch, ...problems].map(({ repo }) => repo))
  const said = new Set(here.flatMap(({ untouched }) => untouched))
  const quiet = project.repos.map(({ name }) => name).filter((name) => !busy.has(name) && !said.has(name))
  return [
    `# ${project.name}\n${plural(project.repos.length, 'repository', 'repositories')}. ${project.isTask ? 'This folder is the workspace of one task.' : 'This is the original folder.'}\n`,
    block(project.isTask ? 'In this workspace' : 'Checked out here', [here.length ? here.map(changeText).join('\n\n') : 'Nothing changed yet.']),
    block('Other work', [...others.slice(0, MOST_CHANGES).map(shortText), ...(others.length > MOST_CHANGES ? [`- And ${others.length - MOST_CHANGES} more.`] : [])]),
    block('Not on a branch yet', notOnABranch.map((part) => `- ${part.repo}: ${looseText(part)}${filesText(part)}`)),
    block('Just started', looseRuns.map(({ title, lead }) => `- ${title}${lead ? `, by ${lead}` : ''}`)),
    block('Finished', finished.slice(0, MOST_CHANGES).map((change) => `- ${cardOf(change).title} (${listed(change.parts.map(({ repo }) => repo))})`)),
    block('Without changes', quiet.length ? [quiet.join(', ')] : []),
    block('Problems', [...new Set([...problems.map(({ text }) => text), github.problem && `${github.problem} What's here about pull requests can be old or missing.`].filter(Boolean))].map((problem) => `- ${problem}`))
  ].filter(Boolean).join('\n').trimEnd()
}

/** All of one change, a repository after the other in the order to merge them. */
function changeText(change) {
  const { title, authors, why, reason, next, approval, parts, untouched } = detailOf(change)
  return [
    `### ${title}${authors.length ? ` (${listed(authors)})` : ''}`,
    why,
    `Next: ${line(next)}`,
    approval && `Review: ${line(approval)}`,
    ...parts.map((part, index) => partText(part, change.parts[index])),
    untouched.length > 0 && `Nothing changed in ${listed(untouched, 20)}.`,
    change.isGuess && reason
  ].filter(Boolean).join('\n')
}

function partText({ repo, step, purpose, branch, size, commits, pull, notes }, part) {
  const facts = part.isLost ? [] : [size.files ? `${plural(size.files, 'file')} (+${size.added} −${size.removed})` : 'No files', plural(commits, 'commit'), pull && `${pull.label.toLowerCase()} pull request ${pull.url}`]
  const loose = part.files.filter(({ isLoose }) => isLoose).map(({ path }) => path)
  return [
    `${step ? `${step}.` : '-'} ${repo}, on ${branch ?? 'no branch'}${purpose ? `: ${purpose}` : ''}`,
    facts.length && `   ${facts.filter(Boolean).join(', ')}.`,
    notes.length && `   ${notes.map(({ text }) => text).join('. ')}.`,
    loose.length && `   Not committed: ${shortList(loose)}`
  ].filter(Boolean).join('\n')
}

/** A name can have a line break in it, and then the rest would look like something that we say. Git uses quotes too. */
const named = (path) => (/\p{Cc}/u.test(path) ? JSON.stringify(path) : path)
const shortList = (paths) => `${paths.slice(0, MOST_FILES).map(named).join(', ')}${paths.length > MOST_FILES ? ` and ${paths.length - MOST_FILES} more` : ''}`
const filesText = ({ files }) => (files.length ? `: ${shortList(files.map(({ path }) => path))}` : '')

function shortText(change) {
  const { title, branch, repos, place, next } = cardOf(change)
  const names = [branch && branch !== title && `branch ${branch}`, listed(repos, 8), place && `in ${place.root}`].filter(Boolean)
  return `- ${title} (${names.join('; ')}). ${line(next)}`
}

/** How a change looks after an agent described it, and what that leaves open. */
export function afterDescribing({ project, changes, notOnABranch }, id) {
  const change = changes.find((item) => item.id === id)
  if (!change) return 'Saved. It shows up once something changes in one of these repositories.'
  const unknown = change.parts.filter(({ how }) => how !== 'described').map(({ repo }) => repo)
  // What was there before the task belongs to the person. An agent has no business with it.
  const loose = notOnABranch.filter((part) => !part.isFromBefore && isInside(part.folder, project.here)).map(({ repo, branch }) => `${repo} (${branch ? `on ${branch}` : 'without a branch'})`)
  return [
    'Saved. This is how it looks for the person now:\n',
    `${changeText(change)}\n`,
    unknown.length > 0 && `${listed(unknown, 20)} ${unknown.length > 1 ? 'have' : 'has'} changes too, and nobody said what for. Describe ${unknown.length > 1 ? 'them' : 'it'} as well if ${unknown.length > 1 ? 'they belong' : 'it belongs'} to this.`,
    loose.length > 0 && `There's also work outside of any change, in ${listed(loose, 20)}. If it belongs to this one, move it to a branch with the same name.`
  ].filter(Boolean).join('\n').trimEnd()
}

/** What to add to each pull request of the change that somebody works on here. */
export function relatedTexts({ project, changes, visibility, github }) {
  const here = changes.filter((change) => isIn(change, project) && change.parts.some(({ how }) => how === 'described'))
  if (!here.length) throw new Problem('Nobody described the change in this folder yet. Call describe_change first.')
  const texts = here.flatMap((change) => change.parts.map((part) => ({ part, change, related: relatedTo(change, part, visibility) })).filter(({ related }) => related))
  if (!texts.length) {
    if (github.problem) throw new Problem(`${github.problem} Without GitHub, nobody knows which pull requests there are.`)
    const without = here.flatMap(({ parts }) => parts).filter(({ pull }) => !pull).map(({ repo }) => repo)
    throw new Problem(`There's nothing to link yet. That takes at least two open pull requests of the same change.${without.length ? ` Without one: ${listed(without, 20)}.` : ''}`)
  }
  const missing = here.flatMap(({ parts }) => parts).filter(({ pull, isEmpty, how }) => !pull && !isEmpty && how === 'described').map(({ repo }) => repo)
  return [
    'Add each text to the end of the description of its pull request, and keep everything else that is there. When a text between the same two comments is already there, replace it.',
    ...texts.flatMap(({ part, related }) => [
      `\n## ${part.pull.url}`,
      related.leftOut.length > 0 && `Some people who can read this one don't know about ${listed(related.leftOut, 20)}. Don't name ${related.leftOut.length > 1 ? 'them' : 'it'} there.`,
      related.text
    ]),
    missing.length > 0 && `\n${listed(missing, 20)} ${missing.length > 1 ? "don't have pull requests" : "doesn't have a pull request"} yet. Call this again when ${missing.length > 1 ? 'they do' : 'it does'}.`
  ].filter(Boolean).join('\n')
}
