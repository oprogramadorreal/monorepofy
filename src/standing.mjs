// Where each repository stands: the branch that's checked out, what its remote has for that, and what's in the way of
// moving it. This only looks. The panel shows it, and actions.mjs asks it again right before it changes something.
import { createHash } from 'node:crypto'
import { apart, isShared, lookAt, ruleFor, sentTo, sourceOf } from './git.mjs'
import { isSame } from './paths.mjs'
import { defaultBranchOf, readRepository } from './repository.mjs'

const plural = (count, one, many = `${one}s`) => `${count.toLocaleString('en-US')} ${count === 1 ? one : many}`

/** Whether Git knows a file. When somebody took it out for the next commit and it's still there, it does. */
const isKnown = ({ isNew, isStaged }) => !isNew || isStaged

/**
 * How one repository stands where somebody works on it.
 * @param {object} repo As the project has it, with where it's checked out.
 * @param {object} look What's there, see `lookAt`.
 * @param {object} original The same for its original folder, which knows the other ones.
 * @param {(folder: string) => object | undefined} [lookIn] What's in one of those, when somebody looked.
 */
export async function standingOf(repo, look, original, lookIn = () => undefined) {
  const { folder, identity, branch, head, busy, remotes, files } = look
  const current = look.branches.find(({ name }) => name === branch)
  const upstream = current?.upstream ?? null
  const tip = upstream && (await look.tipOf(upstream.ref))
  const way = tip && head ? await apart(folder, head, tip) : null
  const others = [original, ...original.worktrees].filter((other) => !isSame(other.folder, folder)).map((other) => lookIn(other.folder) ?? other)
  const names = [...new Set([...original.branches.map(({ name }) => name), ...others.map((other) => other.branch), branch].filter(Boolean))]
  const follows = upstream && { remote: upstream.remote, name: upstream.name }
  const isIts = Boolean(follows) && (await isSameBranch(look, branch, upstream))
  const isThere = async (place) => Boolean(place && (await look.tipOf(`refs/remotes/${place.remote}/${place.name}`)))
  const places = isIts || !current ? [] : [await ruleFor(look, current), look.remote && { remote: look.remote, name: branch }, isShared(look, branch) ? null : await sentTo(look, branch)]
  const areThere = await Promise.all(places.map(isThere))
  const namesake = places.find((_, index) => areThere[index]) ?? null
  const remote = follows?.remote ?? look.remote
  return {
    repo: repo.name,
    folder,
    gitFolder: look.gitFolder,
    /** Another one after everything that can make a button mean something else than what somebody saw. */
    mark: createHash('sha1').update(JSON.stringify([identity, branch, head, busy, follows])).digest('hex').slice(0, 12),
    branch,
    head,
    busy,
    isBare: look.isBare,
    isLone: look.isLone,
    changed: files.filter((file) => isKnown(file) && !file.isInner).length,
    added: files.filter((file) => !isKnown(file)).length,
    /** Repositories inside of this one that are at another commit than the one that this one wants. */
    inner: files.filter(({ isInner }) => isInner).length,
    /** The branch that Git pulls from. */
    follows,
    /** Whether that's the same work, and not only the branch that this one was made from. */
    isIts,
    /**
     * A branch on the remote with the same name, or the one that it was or will be pushed to. Git doesn't know that they
     * belong together.
     */
    namesake,
    /** One that many work on can have another name on the remote. Or somebody only started it from that one. */
    isUnclear: Boolean(follows) && !isIts && !namesake && isShared(look, branch),
    /** Commits that only this one has, and that only the other one has. Null when nobody here knows. */
    ahead: way?.onlyA ?? null,
    behind: way?.onlyB ?? null,
    /** Where it belongs. In a task folder, that's the branch of the task. And in a group, somebody made a worktree for its branch. */
    home: repo.task ? repo.task.branch : repo.isWorktree ? branch : await defaultBranchOf(original, names, repo.base),
    /** The branches that are checked out somewhere else. Git only lets a branch be in one place. */
    elsewhere: others.filter((other) => other.branch).map((other) => ({ branch: other.branch, folder: other.folder })),
    names,
    remotes: remotes.map(({ name }) => name),
    remote: look.remote,
    /** When something came from there last. All worktrees share what came, wherever somebody asked for it. */
    fetchedAt: Math.max(0, ...[look, ...others].filter((other) => other.fetchedAt && (remotes.length < 2 || isFrom(remotes, remote, other.fetchedFrom))).map((other) => other.fetchedAt)) || null
  }
}

/**
 * The branch that this one follows can be another one: Git also writes that down for the branch that somebody started
 * from. Getting what's new there would mix the two.
 */
async function isSameBranch(look, branch, upstream) {
  if (upstream.name === branch) return true
  const { remote, name } = await sourceOf(look, look.branches.find((item) => item.name === branch), isShared(look, branch), { isForPull: true })
  return remote === upstream.remote && name === upstream.name
}

/** Git leaves out the end of an address when it writes down where something came from. */
const isFrom = (remotes, name, address) => {
  const plain = (url) => url?.replace(/\/\/[^/@]*@/, '//').replace(/\/+$/, '').replace(/\.git$/, '')
  return plain(remotes.find((remote) => remote.name === name)?.url) === plain(address ?? undefined)
}

/**
 * The same, read again right now. `files` are the ones that Git knows and that aren't committed, and `inners` are the
 * repositories inside of this one that aren't where it wants them. New files can also show up because another branch
 * ignores other ones. Null when Git can't read it.
 */
export async function standingNow(repo) {
  const look = await lookAt(repo.checkout, repo)
  if (!look) return null
  const original = isSame(repo.checkout, repo.folder) ? look : ((await readRepository(repo.folder, repo)) ?? look)
  const known = look.files.filter(isKnown)
  return {
    ...(await standingOf(repo, look, original)),
    files: known.filter(({ isInner }) => !isInner).map(({ path, state }) => `${state} ${path}`).sort(),
    inners: known.filter(({ isInner }) => isInner).map(({ path }) => path),
    look
  }
}

// ---- What a button can do ----------------------------------------------------------------------

export const nameOf = ({ remote, name }) => `${remote}/${name}`
const stays = (text) => ({ state: 'stays', text })
const same = (text) => ({ state: 'same', text })
const alone = (text) => ({ state: 'alone', text })
const READY = { state: 'ready', text: '' }
/** Files that Git knows and files that it doesn't are the same for whoever forgot to commit them. */
export function uncommitted({ changed, added, inner }) {
  if (changed || added) return changed ? `${plural(changed + added, 'file')} not committed` : `${plural(added, 'new file')} not committed`
  return `${plural(inner, 'repository inside of it is', 'repositories inside of it are')} at another commit`
}
const isBusy = ({ busy }) => stays(`It's in the middle of a ${busy}. Finish that first, or stop it.`)
/** What there is to know about a repository that Git can't read. */
export const unreadable = (repo, folder) => ({ repo, folder, gitFolder: folder, mark: 'unreadable', isUnreadable: true })
export const UNREADABLE = "Git can't read it. Run git status in it to see why."

/**
 * Whether a branch can move forward to what its remote has, and why not. That's only possible while it has nothing of its
 * own: everything else needs somebody who decides.
 * @param {{ isOne?: boolean }} [how] With `isOne`, it's only about this repository. Then its files don't have to be
 *   committed, because Git itself refuses when one of them is in the way.
 */
export function pullOf(standing, { isOne = false } = {}) {
  const { isBare, busy, branch, head, follows, isIts, isUnclear, namesake, remote, ahead, behind, changed } = standing
  if (standing.isUnreadable) return stays(UNREADABLE)
  if (isBare) return stays("It's a bare repository, so nothing is checked out in it.")
  if (busy) return isBusy(standing)
  if (!branch) return stays('No branch is checked out.')
  if (!head) return stays(`${branch} has no commit yet.`)
  if (!remote) return alone('It has no remote.')
  if (namesake) return stays(`Git doesn't know that ${branch} belongs to ${nameOf(namesake)}. To tell it, run git branch -u ${nameOf(namesake)} in it.`)
  if (isUnclear) return stays(`${branch} follows ${nameOf(follows)}, and nobody knows whether that's the same branch. Pull it in a terminal.`)
  if (!follows || !isIts) return alone(`${branch} isn't on a remote yet.`)
  if (!standing.remotes.includes(follows.remote)) return stays(`${branch} comes from an address and not from a remote. Pull it in a terminal.`)
  if (behind === null) return stays(`Nobody here knows what's in ${nameOf(follows)}.`)
  if (!behind) return same('Nothing new.')
  if (ahead) return stays(`${plural(ahead, 'commit')} here and ${behind.toLocaleString('en-US')} on ${nameOf(follows)}. Merge or rebase it yourself, or ask an agent.`)
  if (changed && !isOne) return stays(`${uncommitted(standing)}. To pull it anyway, press it in the list.`)
  return READY
}

/**
 * Whether another branch can be checked out, and why not. What somebody hasn't committed yet belongs to the branch that
 * they're on, so it never comes along by itself.
 * @param {string | null} to
 * @param {{ isSure?: boolean }} [how] With `isSure`, somebody said that new files can come along.
 */
export function switchOf(standing, to, { isSure = false } = {}) {
  const { isBare, busy, branch, head, isLone, changed, added, inner, elsewhere } = standing
  if (standing.isUnreadable) return stays(UNREADABLE)
  if (isBare) return stays("It's a bare repository, so nothing is checked out in it.")
  if (busy) return isBusy(standing)
  if (!to) return stays("Nobody knows which branch is its default. You can choose one in Orca's project settings.")
  if (branch === to) return same(`On ${to} already.`)
  if (!head) return stays(`${branch ?? 'It'} has no commit yet.`)
  if (changed || inner || (added && !isSure)) return stays(`${uncommitted(standing)}.`)
  if (isLone) return stays("It's at a commit that isn't on any branch. Nobody would find that again.")
  const other = elsewhere.find((item) => item.branch === to)
  if (other) return stays(`${to} is checked out in another folder, ${other.folder}.`)
  return READY
}
