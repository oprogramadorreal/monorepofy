// What an agent reads about the work in a project. It's the same as in the panel, as plain text.
import { isAt } from './changes.mjs'
import { describedIn } from './descriptions.mjs'
import { Problem } from './problem.mjs'
import { relatedTo } from './related.mjs'
import { isInside } from './paths.mjs'
import { cardOf, detailOf, listed, looseText, movedText, nameOf, plural, pullsIn, reposOf } from './view.mjs'

/** Everything after this is only a number. Agents pay for each word. */
const MOST_FILES = 8
const MOST_CHANGES = 12

const line = ({ title, text }) => `${title}${/[.!?]$/.test(title) ? '' : '.'}${text ? ` ${text}` : ''}`
const block = (title, lines) => (lines.length ? [`## ${title}`, ...lines, ''].join('\n') : null)

/** Whether it's what somebody works on right here. The original folder also has branches that aren't checked out. */
const isWorkIn = (change, project) => change.isHere && (project.isTask || change.parts.some((part) => part.isCheckedOut && isAt(part, project)))

/** What kind of folder the agent is in. */
function whereFrom({ isTask, isGroup, group }) {
  if (isGroup) return `Each one has a folder of its own, and you're in ${group.mine}.`
  return isTask ? 'This folder is the workspace of one task.' : 'This is the original folder.'
}

/** Everything that's going on, the work in this folder first. */
export function report({ project, changes, notOnABranch, looseRuns, github, problems }) {
  const open = changes.filter(({ isFinished }) => !isFinished)
  const here = open.filter((change) => isWorkIn(change, project))
  const others = open.filter((change) => !here.includes(change)).sort((a, b) => (b.changedAt ?? 0) - (a.changedAt ?? 0))
  const finished = changes.filter(({ isFinished }) => isFinished)
  const busy = new Set([...open.flatMap(({ parts }) => parts), ...notOnABranch, ...problems].map(({ repo }) => repo))
  const said = new Set(here.flatMap(({ untouched }) => untouched))
  const quiet = project.repos.map(({ name }) => name).filter((name) => !busy.has(name) && !said.has(name))
  return [
    `# ${project.name}\n${plural(project.repos.length, 'repository', 'repositories')}. ${whereFrom(project)}\n`,
    block(project.isTask ? 'In this workspace' : 'Checked out here', [here.length ? here.map((change) => changeText(change, project)).join('\n\n') : 'Nothing changed yet.']),
    block('Other work', [...others.slice(0, MOST_CHANGES).map(shortText), ...(others.length > MOST_CHANGES ? [`- And ${others.length - MOST_CHANGES} more.`] : [])]),
    block('Not on a branch yet', notOnABranch.map((part) => `- ${part.repo}: ${looseText(part)}${filesText(part)}`)),
    block('Just started', looseRuns.map(({ title, lead }) => `- ${title}${lead ? `, by ${lead}` : ''}`)),
    block('Finished', finished.slice(0, MOST_CHANGES).map((change) => `- ${cardOf(change).title} (${listed(reposOf(change.parts))})`)),
    block('Without changes', quiet.length ? [quiet.join(', ')] : []),
    block('Problems', [...new Set([...problems.map(({ text }) => text), github.problem && `${github.problem} What's here about pull requests can be old or missing.`].filter(Boolean))].map((problem) => `- ${problem}`))
  ].filter(Boolean).join('\n').trimEnd()
}

/** All of one change, a repository after the other in the order to merge them. */
function changeText(change, project) {
  const { title, authors, why, reason, next, approval, parts, untouched } = detailOf(change)
  return [
    `### ${title}${authors.length ? ` (${listed(authors)})` : ''}`,
    why,
    `Next: ${line(next)}`,
    approval && `Review: ${line(approval)}`,
    ...parts.map((part, index) => partText(part, change.parts[index], project)),
    untouched.length > 0 && `Nothing changed in ${listed(untouched, 20)}.`,
    change.isGuess ? reason : movedText(change)
  ].filter(Boolean).join('\n')
}

function partText({ repo, step, purpose, branch, size, commits, pull, notes }, part, project) {
  const facts = part.isLost ? [] : [size.files ? `${plural(size.files, 'file')} (+${size.added} −${size.removed})` : 'No files', plural(commits, 'commit'), pull && `${pull.label.toLowerCase()} pull request ${pull.url}`]
  const loose = part.files.filter(({ isLoose }) => isLoose).map(({ path }) => path)
  // In a group, it can be in any of the worktrees, and nobody would find it.
  const where = project.isGroup && part.isCheckedOut && !part.place?.elsewhere && !isInside(part.folder, project.here) ? `, in ${part.folder}` : ''
  return [
    `${step ? `${step}.` : '-'} ${repo}, on ${branch ?? 'no branch'}${where}${purpose ? `: ${purpose}` : ''}`,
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
  const { title, branch, repos, place, elsewhere, next, approval } = cardOf(change)
  const names = [branch && branch !== title && `branch ${branch}`, listed(repos, 8), place ? `in ${place.root}` : elsewhere && `in ${elsewhere}`].filter(Boolean)
  // In the panel, a color says that there's a doubt.
  return `- ${title} (${names.join('; ')}). ${line(next)}${approval && approval.tone !== 'success' ? ` Review: ${line(approval)}` : ''}`
}

/** How a change looks after an agent described it, and what that leaves open. */
export function afterDescribing({ project, changes, notOnABranch }, id) {
  const change = changes.find((item) => item.id === id)
  if (!change) return 'Saved. It shows up once something changes in one of these repositories.'
  const unknown = change.parts.filter(({ how }) => how !== 'described').map(nameOf)
  // In a group, the others can have anybody's work. Only what the change is about is the agent's business.
  const isMine = (part) => isAt(part, project) || (project.isGroup && change.parts.some(({ repo, folder }) => repo === part.repo && folder === part.folder))
  // What was there before the task belongs to the person. An agent has no business with it.
  const loose = notOnABranch.filter((part) => !part.isFromBefore && isMine(part)).map(({ repo, branch }) => `${repo} (${branch ? `on ${branch}` : 'without a branch'})`)
  return [
    'Saved. This is how it looks for the person now:\n',
    `${changeText(change, project)}\n`,
    unknown.length > 0 && `${listed(unknown, 20)} ${unknown.length > 1 ? 'have' : 'has'} changes too, and nobody said what for. Describe ${unknown.length > 1 ? 'them' : 'it'} as well if ${unknown.length > 1 ? 'they belong' : 'it belongs'} to this.`,
    loose.length > 0 && `There's also work outside of any change, in ${listed(loose, 20)}. If it belongs to this one, move it to a branch with the same name.`
  ].filter(Boolean).join('\n').trimEnd()
}

/** What a description is called in its file. */
const idOf = ({ id }) => id.replace(/^described:/, '')
const isTitle = (title, said) => title.trim().toLowerCase() === said.trim().toLowerCase()

/** How an agent can name these changes. Two of them can have the same title. */
const namesOf = (some) => some.map((change) => {
  const { title, parts } = change
  const repos = listed(reposOf(parts))
  const isOnly = some.filter((other) => isTitle(other.title, title)).length === 1
  return `“${title}” (${isOnly ? repos : `${repos}, on ${listed([...new Set(parts.map(({ branch }) => branch))])}, ID ${idOf(change)}`})`
}).join(', ')

/**
 * The change that an agent asks about: the one that it names, or its own. Several of them can work in the same
 * folder, and none has any business with the pull requests of another one.
 * @param {object[]} described Every change that somebody described.
 * @param {{ change?: string, last?: string | null, chat?: string | null, descriptions?: object[] }} asked `last` is the
 *   ID of what this agent described last. Once its server was started again, only the chat can tell.
 */
function askedFor(described, project, { change: said, last = null, chat = null, descriptions = [] }) {
  if (said !== undefined && typeof said !== 'string') throw new Problem('"change" has to be a title.')
  if (said !== undefined) {
    const named = described.filter((change) => isTitle(change.title, said) || idOf(change) === said.trim())
    if (named.length === 1) return named[0]
    if (named.length) throw new Problem(`Several changes are called that: ${namesOf(named)}. Call this again with the ID of yours in "change".`)
    throw new Problem(`There's no change called “${said.trim()}” here.${described.length ? ` There are: ${namesOf(described)}.` : ' Nobody described one yet.'}`)
  }
  const own = descriptions.find(({ id }) => id === last) ?? describedIn(chat, descriptions)[0]
  if (own) {
    const change = described.find((item) => idOf(item) === own.id)
    if (change) return change
    throw new Problem(`There's nothing left of “${own.title}”, which is what you described. If the work goes on somewhere else, call describe_change again.`)
  }
  const here = described.filter((change) => isWorkIn(change, project))
  if (!here.length) throw new Problem('Nobody described the change in this folder yet. Call describe_change first.')
  if (here.length > 1) throw new Problem(`You didn't describe a change yet, and there are several here: ${namesOf(here)}. Call this again with the title of yours in "change".`)
  // In a task folder, everybody works on the same one.
  if (project.isTask) return here[0]
  const isFromChat = descriptions.some(({ id, chats }) => id === idOf(here[0]) && chats.length)
  throw new Problem(`You didn't describe a change yet. ${namesOf(here)} ${isFromChat ? 'is from another chat' : 'can be from another agent'}. If you work on that one, call this again with its title in "change".`)
}

/** What to add to each pull request of one change. For `asked`, see `askedFor`. */
export function relatedTexts({ project, changes, visibility, github }, asked = {}) {
  const change = askedFor(changes.filter(({ parts }) => parts.some(({ how }) => how === 'described')), project, asked)
  const { title, parts } = change
  const texts = pullsIn(parts).map((part) => ({ part, related: relatedTo(change, part, visibility, changes) })).filter(({ related }) => related)
  if (!texts.length) {
    if (github.problem) throw new Problem(`${github.problem} Without GitHub, nobody knows which pull requests there are.`)
    const without = parts.filter(({ pull }) => !pull).map(nameOf)
    throw new Problem(`There's nothing to link in “${title}” yet. That takes at least two open pull requests of the same change.${without.length ? ` Without one: ${listed(without, 20)}.` : ''}`)
  }
  const missing = parts.filter(({ pull, isEmpty, how }) => !pull && !isEmpty && how === 'described').map(nameOf)
  return [
    `These texts are for “${title}”. Add each one to the end of the description of its pull request, and keep everything else that is there. When a text between the same two comments is already there, replace it.`,
    ...texts.flatMap(({ part, related }) => [
      `\n## ${part.pull.url}`,
      !part.pull.isOwn && 'Somebody else opened this one. Only change it if the person wants that.',
      related.leftOut.length > 0 && `Some people who can read this one don't know about ${listed(related.leftOut, 20)}. Don't name ${related.leftOut.length > 1 ? 'them' : 'it'} there.`,
      related.noOrder && `It says no order, because ${related.noOrder}. Leave it like that.`,
      related.text
    ]),
    missing.length > 0 && `\n${listed(missing, 20)} ${missing.length > 1 ? "don't have pull requests" : "doesn't have a pull request"} yet. Call this again when ${missing.length > 1 ? 'they do' : 'it does'}.`
  ].filter(Boolean).join('\n')
}
