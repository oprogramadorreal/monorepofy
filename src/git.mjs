// What Git says about the repositories in a folder. Everything here only reads: no fetch, no index
// refresh, nothing written to a repository.
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { filesIn, identityOf, isMoved } from './disk.mjs'
import { idInLfs, mayUseLfs, WITHOUT_LFS } from './lfs.mjs'
import { byPath, namesOf } from './paths.mjs'
import { LONG_LIVED, readRepository, remotesIn, settingsOf, stateAt, tipNow, USUAL_MAIN, withoutRemote } from './repository.mjs'
import { run } from './run.mjs'

/**
 * A repository can name a program that watches its files, and this never starts it. When somebody saved a file
 * again as it was, Git finds that out while it compares, and doesn't write it down.
 */
const ONLY_LOOK = ['-c', 'core.fsmonitor=false', '-c', 'diff.autoRefreshIndex=false', ...WITHOUT_LFS]

/** What Git answers, or null when it can't. */
async function git(cwd, args, input) {
  const { error, stdout } = await run('git', [...ONLY_LOOK, ...args], { cwd, input })
  return error ? null : stdout
}

/**
 * The same for a question about the files in a folder that somebody looked at. When something else is there by now, the
 * answer would be about somebody else's files. `at` is as in `isMoved`.
 */
async function gitHere(at, args, input) {
  const answer = isMoved(at) ? null : await git(at.folder, args, input)
  return isMoved(at) ? null : answer
}

/** Answers about commits never change, so each question is asked once, as long as there's room for them. */
const answers = new Map()
const MOST_LETTERS = 50_000_000
let letters = 0
/** By folder, what Git said no to: two commits have nothing in common. That changes when more of their history comes. */
const denied = new Map()
const questionIn = (cwd, args) => [cwd, ...args].join('\0')
/** With `read`, what this makes of the answer is all that stays. */
async function gitOnce(cwd, args, read = (text) => text) {
  const key = questionIn(cwd, args)
  if (answers.has(key)) return answers.get(key)
  if (denied.get(cwd)?.has(key)) return null
  const { error, stdout } = await run('git', [...ONLY_LOOK, ...args], { cwd })
  // With any other number, it couldn't find out.
  if (error?.code === 1) denied.set(cwd, new Set([...(denied.get(cwd) ?? []), key]))
  if (error) return null
  const answer = read(stdout)
  keep(key, answer)
  return answer
}

function keep(key, answer) {
  // Somebody else can have asked the same in the meantime.
  if (answers.has(key)) return
  answers.set(key, answer)
  letters += key.length + answer.length
  for (const [oldest, text] of answers) {
    if (letters <= MOST_LETTERS) break
    answers.delete(oldest)
    letters -= oldest.length + text.length
  }
}

/**
 * The repositories inside a folder, by their path from there. It looks three levels deep, so
 * client/project is found too, and never inside a repository or through a link.
 */
export async function reposIn(folder, levels = 3) {
  const entries = await readdir(folder, { withFileTypes: true }).catch(() => [])
  const folders = entries.filter((entry) => entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'node_modules')
  const found = await Promise.all(folders.map(async ({ name }) => {
    if (existsSync(join(folder, name, '.git'))) return [name]
    return levels > 1 ? (await reposIn(join(folder, name), levels - 1)).map((repo) => `${name}/${repo}`) : []
  }))
  return found.flat().sort()
}

/** Whether the folder is a Git repository itself. */
export const isRepository = (folder) => existsSync(join(folder, '.git'))

/** Whether Git keeps something at this path. Null when there's a repository and it doesn't answer. */
export async function isTracked(folder, path) {
  // On Windows and macOS, a name in other letters is the same file.
  const files = await git(folder, ['ls-files', '-z', '--', `:(icase,literal)${path}`])
  if (files !== null) return files !== ''
  for (let above = folder; ; above = dirname(above)) {
    if (isRepository(above)) return null
    if (above === dirname(above)) return false
  }
}

// ---- What's there now --------------------------------------------------------------------------

/** How many space-separated fields `git status` puts before the path of each kind of line. */
const FIELDS_BEFORE_PATH = { 1: 8, 2: 9, u: 10, '?': 1 }

/**
 * The commit, the branch and the uncommitted files in what `git status` answers. With `upstream`, that's the branch that
 * this one follows, and how many commits each of them has alone.
 */
export function readStatus(text) {
  const found = { head: null, branch: null, upstream: null, files: [] }
  const byName = new Map()
  const lines = text.split('\0')
  for (let i = 0; i < lines.length; i++) {
    const [kind, second, ...rest] = lines[i].split(' ')
    if (kind === '#') {
      const value = rest.join(' ')
      if (second === 'branch.oid' && value !== '(initial)') found.head = value
      if (second === 'branch.head' && value !== '(detached)') found.branch = value
      if (second === 'branch.upstream') found.upstream = { name: value }
      // It's missing when nobody fetched that branch.
      if (second === 'branch.ab') [found.upstream.ahead, found.upstream.behind] = value.match(/\d+/g).map(Number)
    } else if (kind in FIELDS_BEFORE_PATH) {
      const fields = lines[i].split(' ')
      const path = fields.slice(FIELDS_BEFORE_PATH[kind]).join(' ')
      // A rename has its old name in the next one.
      const from = kind === '2' ? lines[++i] : null
      // A path that ends in a slash is another repository inside this one.
      if (path.endsWith('/')) continue
      const isKnown = kind === '1' || kind === '2'
      const file = byName.get(path) ?? { path, from, state: '', isNew: false, isConflict: kind === 'u', isStaged: isKnown && second[0] !== '.', isUnstaged: isKnown && second[1] !== '.', index: isKnown ? { id: fields[7], isSameMode: fields[4] === fields[5] } : null }
      // Somebody took it out of Git, and it's still there. Git has two lines about that, and it's one file.
      if (!byName.has(path)) found.files.push(file)
      byName.set(path, file)
      // One that Git calls S is another repository inside of this one, and what's different is the commit that it's at.
      Object.assign(file, kind === '?' ? { state: '?', isNew: true } : { state: second, ...(fields[2].startsWith('S') && { isInner: true }) })
    }
  }
  return found
}

/** One look at a repository, or null when Git can't read it. */
export async function lookAt(folder, chosen = {}) {
  /** Everything that somebody reads from this folder later is only about what's here now. */
  const at = { folder, identity: identityOf(folder) }
  forgetMissing(at)
  const known = await readRepository(folder, chosen)
  const follows = known?.branches.find(({ name }) => name === known.branch)?.upstream
  const tip = follows && (await known.tipOf(follows.ref))
  const status = await gitHere(at, ['status', '--porcelain=v2', '--branch', '--untracked-files=all', '-z'])
  if (status === null) return known?.isBare ? { ...known, ...at, files: [] } : null
  const now = readStatus(status)
  // Git also said how far these two are apart, as long as nobody moved one of them in the meantime.
  if (tip && now.upstream?.name === `${follows.remote}/${follows.name}` && now.head === known.head && (await tipNow(known.gitFolder, follows.ref)) === tip) keepApart(folder, now.head, tip, now.upstream)
  if (now.files.some(({ isConflict }) => isConflict) && !(await addGone(at, now.files))) return null
  const repository = known ?? (await askRepository(folder, now, chosen))
  if (!repository) return null
  const disk = filesIn(at)
  const files = await withLfs(repository, now.files, disk)
  const isLone = repository.branch === null && repository.head !== null && (await isOnNoBranch(at, repository.head))
  // Without this, some of it could be about one folder and the rest about another one.
  return isMoved(at) ? null : { ...repository, ...at, isLone, files: files.map((file) => ({ ...file, editedAt: disk.stat(file.path)?.mtimeMs ?? null })) }
}

/** Whether nobody would find a commit again once something else is checked out. When Git doesn't answer, it can be. */
const isOnNoBranch = async (at, id) => (await gitHere(at, ['rev-list', '-n1', id, '--not', '--branches', '--remotes', '--tags'])) !== ''

/**
 * Next to a file with conflicts, `git status` can leave out one that's gone from the disk: when their texts are alike,
 * Git takes it for the old name of the other one. This adds those. False when Git doesn't answer.
 */
async function addGone(at, files) {
  const gone = await gitHere(at, ['ls-files', '--deleted', '-z'])
  const byName = new Map(files.map((file) => [file.path, file]))
  const before = new Set(files.map(({ from }) => from))
  for (const path of new Set((gone ?? '').split('\0').filter((name) => name && !before.has(name)))) {
    const file = byName.get(path)
    if (!file) files.push({ path, from: null, state: '.D', isNew: false, isConflict: false, isStaged: false, isUnstaged: true, index: null })
    else if (!file.isConflict) Object.assign(file, { state: `${file.state[0]}D`, isUnstaged: true })
  }
  return gone !== null
}

/**
 * Gives each file in Git LFS the ID that Git would have for it. Git can't compare these here, so this also
 * leaves out the ones that didn't change.
 */
async function withLfs(repository, files, disk) {
  const there = files.filter(({ path, isNew, isUnstaged }) => (isNew || isUnstaged) && disk.stat(path)?.isFile())
  if (!there.length || !(await mayUseLfs(repository))) return files
  const { folder, head } = repository
  const rules = (await git(folder, ['check-attr', '-z', '--stdin', 'filter'], there.map(({ path }) => `${path}\0`).join('')))?.split('\0') ?? []
  // For each file there are its path, the name of the rule, and what that says.
  const inLfs = new Set(rules.filter((_, index) => rules[index + 1] === 'filter' && rules[index + 2] === 'lfs' && index % 3 === 0))
  const found = []
  for (const file of files) {
    const idOnDisk = inLfs.has(file.path) ? await idInLfs(join(folder, file.path), disk.stat(file.path) ?? {}, head?.length === 64 ? 'sha256' : 'sha1') : null
    const isSame = !file.isNew && idOnDisk !== null && idOnDisk === file.index.id && file.index.isSameMode
    if (!isSame) found.push(idOnDisk === null ? file : { ...file, idOnDisk })
    // Only what's staged is different.
    else if (file.isStaged) found.push({ ...file, state: `${file.state[0]}.`, isUnstaged: false })
  }
  return found
}

/** The same as `readRepository`, from Git itself, for a repository that keeps its branches in another way. */
async function askRepository(folder, { branch, head }, chosen) {
  const fields = ['refname', 'objectname', 'symref', 'worktreepath', 'committerdate:unix']
  const [refs, settings] = await Promise.all([
    git(folder, ['for-each-ref', `--format=${fields.map((field) => `%(${field})`).join('%00')}`, 'refs/heads', 'refs/remotes']),
    git(folder, ['config', '-z', '--get-regexp', '^(remote|branch)\\.'])
  ])
  if (refs === null) return null
  // Each one is its name, a line break, and what it says.
  const config = (settings ?? '').split('\0').filter(Boolean).map((item) => {
    const [names, ...lines] = item.split('\n')
    const [section, ...rest] = names.split('.')
    const key = rest.pop()
    return { section, name: rest.length ? rest.join('.') : null, key, value: lines.join('\n') }
  })
  const { remotes, remote, isFollowed, canHaveRule } = remotesIn(config, chosen)
  const tips = new Map()
  const branches = []
  for (const line of refs.split('\n').filter(Boolean)) {
    const [ref, id, target, worktree, date] = line.split('\0')
    tips.set(ref, target ? `ref: ${target}` : id)
    const name = ref.match(/^refs\/heads\/(.+)$/)?.[1]
    if (!name || (worktree && name !== branch)) continue
    branches.push({ name, head: id, date: Number(date) * 1000, ...settingsOf(config, name, remotes) })
  }
  const tipOf = async (ref) => tips.get(ref) ?? null
  const pointer = tips.get(`refs/remotes/${remote}/HEAD`)?.match(/^ref: refs\/remotes\/[^/]+\/(.+)$/)?.[1]
  const usual = USUAL_MAIN.find((name) => tips.has(`refs/heads/${name}`) || tips.has(`refs/remotes/${remote}/${name}`))
  const without = { madeOn: async () => [], madeFrom: async () => null, wasAt: async () => true, wasCalled: async () => false, wasPushed: async () => false, stepThatMade: async () => -1, pushes: async () => [], mergesInto: async () => [] }
  return { folder, isBare: false, ...(await stateAt(folder)), branch, head, branches, worktrees: [], remotes, remote, isFollowed, canHaveRule, settings, tipOf, ...without, mainBranch: withoutRemote(chosen.base, remote) ?? pointer ?? usual ?? null }
}

/**
 * Every branch of a repository, the newest first: the ones here, and the ones that only a remote has, as far as this
 * computer knows. `folder` is where one is checked out. Null when Git doesn't answer.
 * @param {string} folder
 * @param {string[]} remotes Their names.
 * @returns {Promise<{ name: string, remote: string | null, at: number, folder: string | null }[] | null>}
 */
export async function branchesIn(folder, remotes) {
  const text = await git(folder, ['for-each-ref', '--sort=-committerdate', '--format=%(refname)%00%(committerdate:unix)%00%(symref)%00%(worktreepath)', 'refs/heads', 'refs/remotes'])
  if (text === null) return null
  const all = text.split('\n').filter(Boolean).map((line) => line.split('\0')).filter(([, , target]) => !target).map(([ref, date, , worktree]) => {
    const place = ref.startsWith('refs/heads/') ? { remote: null, name: ref.slice('refs/heads/'.length) } : onRemote(ref, remotes)
    return place && { ...place, at: Number(date) * 1000, folder: worktree || null }
  }).filter(Boolean)
  const here = new Set(all.filter(({ remote }) => !remote).map(({ name }) => name))
  return all.filter(({ name, remote }) => !remote || !here.has(name))
}

/**
 * The remote that has a branch, and its name there, from what Git calls it here. A remote can have a slash in its name,
 * and then it can look like the start of another one. Null when it's from none of these.
 */
function onRemote(ref, remotes) {
  const remote = [...remotes].sort((a, b) => b.length - a.length).find((item) => ref.startsWith(`refs/remotes/${item}/`))
  return remote ? { remote, name: ref.slice(`refs/remotes/${remote}/`.length) } : null
}
const isSamePlace = (a, b) => Boolean(a && b) && a.remote === b.remote && a.name === b.name

// ---- What a branch is compared with ------------------------------------------------------------

/** The newest commit of a branch as the remote has it, or as it's here when there's no remote. */
async function tipOf(look, name) {
  const onRemote = look.remote && (await look.tipOf(`refs/remotes/${look.remote}/${name}`))
  return onRemote || look.branches.find((branch) => branch.name === name)?.head || (await look.tipOf(`refs/heads/${name}`))
}

/** The same in the original, for somebody's own copy of a repository. People call that remote upstream. */
export const tipInOriginal = async (look, name) => (look.remotes.some((remote) => remote.name === 'upstream') ? look.tipOf(`refs/remotes/upstream/${name}`) : null)

/** The newest commits of these branches, as far as this computer has them. A copy can be far behind its original. */
export async function tipsOf(look, names) {
  const tips = await Promise.all(names.filter(Boolean).flatMap((name) => [tipOf(look, name), tipInOriginal(look, name)]))
  return [...new Set(tips.filter(Boolean))]
}

/** The newest commits of all shared branches on these remotes, as far as this computer knows. */
export async function sharedOn(look, remotes) {
  const tips = await Promise.all(remotes.flatMap((remote) => [look.mainBranch, ...LONG_LIVED].filter(Boolean).map((name) => look.tipOf(`refs/remotes/${remote}/${name}`))))
  return [...new Set(tips.filter(Boolean))]
}

/** Work goes from many branches into these. */
export const isShared = (look, name) => name === look.mainBranch || LONG_LIVED.includes(name)

/** The newest commits of all shared branches except this one. */
export const sharedTips = (look, except = null) => tipsOf(look, [look.mainBranch, ...LONG_LIVED].filter((name) => name !== except))

/**
 * What the settings for every repository say about where Git pushes branches. Some of them can be in other files that are
 * only for some repositories. Nobody here notices when they change, so this asks again after a while.
 */
let forAll = { at: 0, text: null }
const SETTINGS_ARE_FRESH_MS = 60_000
function settingsForAll() {
  if (Date.now() - forAll.at > SETTINGS_ARE_FRESH_MS) {
    const text = git(tmpdir(), ['config', '--get-regexp', '^(push\\.default|remote\\.pushdefault|remote\\..*\\.push|includeif\\..*\\.path)$'])
    forAll = { at: Date.now(), text: text.then((answer) => answer ?? '') }
  }
  return forAll.text
}

/** What Git said about where it pushes the branches of a repository, by the folder where that one keeps everything. */
const pushes = new Map()

/**
 * Where Git pushes a branch by all of its settings. Null when it wouldn't without somebody who says where to. It answers
 * for all branches at once, and that's good for as long as nobody changes the settings.
 */
async function pushOf(look, name) {
  const { folder, gitFolder } = look
  const settings = [look.settings, await settingsForAll()].join('\0')
  const last = pushes.get(gitFolder)
  // When Git didn't answer, or doesn't know a branch, it gets another chance with the next look.
  const isGood = last?.settings === settings && (last.look === look || Boolean((await last.refs)?.has(name)))
  // Several can find out at the same time that there's something new, and one question is enough.
  if (!isGood && pushes.get(gitFolder) === last) {
    const refs = git(folder, ['for-each-ref', '--format=%(refname:lstrip=2)%00%(push)', 'refs/heads']).then((text) => text && new Map(linesOf(text).map((line) => line.split('\0'))))
    pushes.set(gitFolder, { look, settings, refs })
  }
  const refs = await pushes.get(gitFolder).refs
  return onRemote(refs?.get(name) ?? '', look.remotes.map((remote) => remote.name))
}

/**
 * Where somebody said that Git pushes a branch, when it has another name there. With some settings, that's only what the
 * branch follows, and then nobody said so. Null when there's nothing like that.
 */
export async function ruleFor(look, { name, head, upstream }) {
  // Most people never say so, and a question for each of dozens of repositories takes a while.
  const canBe = head && (look.canHaveRule || /^(remote\..*\.push|includeif\.)/m.test(await settingsForAll()))
  const target = canBe ? await pushOf(look, name) : null
  return target && target.name !== name && !isSamePlace(target, upstream) ? target : null
}

/**
 * Where somebody pushed a branch under another name, although no setting says so, as with "git push origin HEAD:name".
 * Git writes down what it pushed, and the commit says which branch that was: the one that somebody made it on. Null when
 * there's nothing like that, or when it can be about another branch here.
 */
export async function sentTo(look, name) {
  const remotes = look.remotes.map((remote) => remote.name)
  const places = (await look.pushes()).map((push) => ({ ...push, ...onRemote(push.ref, remotes) })).filter((place) => place.name && place.name !== name && !isShared(look, place.name))
  // People also get a branch from there after somebody pushed it, for example to look at its pull request.
  const isFromThere = async (other, at) => (await look.madeFrom(other))?.at > at
  const found = await Promise.all(places.map(async ({ remote, name: called, id, at, by }) => {
    const step = await look.stepThatMade(name, id)
    const others = step < 0 ? [] : by.filter((other) => other !== name)
    return { remote, name: called, step: (await Promise.all(others.map((other) => isFromThere(other, at)))).includes(false) ? -1 : step }
  }))
  const [newest] = found.filter(({ step }) => step >= 0).sort((a, b) => b.step - a.step)
  return newest ? { remote: newest.remote, name: newest.name } : null
}

/**
 * Where a branch goes on a remote, and what's there. The settings of Git can say so. Otherwise it's the same name on
 * the usual remote. But people push to more than one, and then the one that has the most of this branch is it.
 *
 * A branch that was made from another one can follow that, which doesn't mean that it goes there. It does when somebody
 * pushed it there already, when Git says that it pushes it there, or when Orca or GitHub's command line made it: they
 * only let a branch follow another name to go on with a pull request. Git can also push it to one that it doesn't follow.
 * @param {boolean} [isLoose] Work goes from many branches into this one. In a task folder it can also be the task's own
 *   that's only called like that.
 * @param {{ near?: { remote: string, name: string }[], isForPull?: boolean }} [how] `near` is where it was when somebody
 *   described it. With `isForPull`, it's about where new commits come from. Then it doesn't matter where they go.
 * @returns {Promise<{ remote: string | null, name: string, head: string | null, trust: 'set' | 'usual' | 'seen', isWhole?: boolean, goal?: { remote: string | null, name: string }, gone?: { remote: string, name: string } | null }>}
 *   `head` is null as long as it isn't there, as far as this computer knows. Without a setting, it's the `usual`
 *   place. With `seen`, all that anybody knows is that the same commits are there, and `isWhole` says whether that's
 *   all of them. Then `goal` is where it goes. When it follows one with another name that isn't there, or had that when
 *   somebody described it, that's `gone`: it can have gone there before.
 */
export async function sourceOf(look, { name, head, upstream = null, pushRemote = null, startedFrom = null }, isLoose = isShared(look, name), { near = [], isForPull = false } = {}) {
  const isNamesake = upstream?.name === name
  const tipAt = async ({ remote, name: there }) => (remote && (await look.tipOf(`refs/remotes/${remote}/${there}`))) || null
  const rule = isForPull ? null : await ruleFor(look, { name, head, upstream })
  if (isLoose) {
    // One that follows another shared one was only made from it too.
    const isMadeFrom = !isNamesake && (isShared(look, upstream?.name) || isStart(upstream, startedFrom))
    const chosen = rule ?? (isMadeFrom ? null : upstream)
    const there = chosen && (await tipAt(chosen))
    const usual = { remote: look.remote, name }
    return there ? { remote: chosen.remote, name: chosen.name, head: there, trust: 'set' } : { ...usual, head: await tipAt(usual), trust: 'usual' }
  }

  // Orca writes down where a branch started. Without that, one that follows a shared branch was only made from it, and
  // nothing but pull requests goes into the main one.
  const isUsualMain = upstream?.name === look.mainBranch && upstream?.remote === look.remote
  const isNew = isStart(upstream, startedFrom) || (isShared(look, upstream?.name) && (isUsualMain || !startedFrom))
  const followed = upstream && !isNamesake && !isNew && (pushRemote ?? upstream.remote) === upstream.remote ? upstream : null
  const isRemote = (remote) => look.remotes.some((item) => item.name === remote)
  // GitHub's command line writes down an address instead of the name of a remote.
  const set = rule ?? (followed && (startedFrom || !isRemote(followed.remote) || (head && isSamePlace(await pushOf(look, name), followed))) ? followed : null)
  const chosen = set?.remote ?? pushRemote ?? (isNamesake ? upstream.remote : null)
  const goal = { remote: chosen ?? look.remote, name: set?.name ?? name, trust: chosen ? 'set' : 'usual' }
  const isGoal = (place) => isSamePlace(place, goal)
  const remotes = [...new Set([goal.remote, ...look.remotes.map((remote) => remote.name)])].filter(Boolean)
  const others = [rule, followed, ...(isNamesake ? [] : near)].filter((place, index, all) => place && all.findIndex((item) => isSamePlace(item, place)) === index)
  const inPlaces = async (places) => (await Promise.all(places.map(async (place) => ({ remote: place.remote, name: place.name, head: await tipAt(place) })))).filter((place) => place.head)
  const known = await inPlaces([...remotes.map((remote) => ({ remote, name })), ...others])
  // When it's nowhere, somebody can still have pushed it under a name that nothing else says.
  const sent = known.length || !head || isForPull ? null : await sentTo(look, name)
  const there = sent ? await inPlaces([sent]) : known
  const gone = others.find((other) => !isGoal(other) && !there.some((place) => isSamePlace(place, other))) ?? null
  // Nearly always, that's all there is, and then there's nothing to ask Git. And nobody here knows what's at an address.
  if (!head || there.every(isGoal) || !isRemote(goal.remote)) return { ...goal, head: there.find(isGoal)?.head ?? null, gone }

  const compared = await Promise.all(there.map(async (place) => ({ ...place, ...(await inCommon(look, { name, head }, place.head)) })))
  const atGoal = compared.find(isGoal)
  const isIts = async (place) => {
    if (isGoal(place)) return true
    // When nobody pushed it there from here, it's somebody else's. It's only the same as long as there's nothing new here.
    if (!place.isFromHere && !place.isExact) return false
    // It can be a new branch that nobody did anything on yet, made from one that's here too.
    if (place.name !== name) return place.isFromHere || !(await look.tipOf(`refs/heads/${place.name}`))
    if (goal.trust === 'usual') return true
    return atGoal ? place.missing < atGoal.missing : place.isWhole
  }
  for (const place of compared.sort((a, b) => a.missing - b.missing || Number(isGoal(b)) - Number(isGoal(a)))) {
    if (!(await isIts(place))) continue
    const { remote, name: called, head: tip, isWhole, isFromHere } = place
    if (isGoal(place)) return { ...goal, head: tip, isWhole }
    return { remote, name: called, head: tip, isWhole, trust: called !== name && isFromHere ? 'set' : 'seen', goal }
  }
  return { ...goal, head: null, gone }
}

/** Whether what Orca wrote down as the start of a branch is this one. */
const isStart = (upstream, start) => {
  const { remote, name, ref } = upstream ?? {}
  return Boolean(start && name) && [ref, `remotes/${remote}/${name}`, `${remote}/${name}`, `refs/heads/${name}`, name].includes(start)
}

/**
 * What another commit has of a branch: how many of its commits are missing there, whether it has some or all of them,
 * and whether one that somebody made on this branch here is there. One that was written again is the same, except for
 * `isExact`. What's in one of the shared branches doesn't count, because everybody has that. When that leaves nothing
 * to compare, only what was made here can say that it's the same work.
 */
export async function inCommon(look, { name, head }, tip) {
  const [shared, made] = await Promise.all([sharedTips(look, name), look.madeOn(name)])
  const [own, there] = await Promise.all([head, tip].map((id) => historyOf(look.folder, shared, id)))
  const [ids, marks] = [new Set(there.map(({ id }) => id)), new Set(there.map(({ mark }) => mark))]
  const missing = tip === head ? 0 : own.filter(({ mark }) => !marks.has(mark)).length
  // After a merge, everybody has its commits. But it's still the one that somebody made here when it ends in one of them.
  const isFromHere = made.some(({ id, isNew }) => isNew && (id === tip || ids.has(id)))
  const isSame = tip === head || (!own.length && isFromHere)
  return {
    missing,
    hasSome: isSame || missing < own.length,
    isWhole: isSame || (own.length > 0 && !missing),
    isExact: tip === head || (own.length > 0 && own.every(({ id }) => ids.has(id))),
    isFromHere
  }
}

/** Every place where a commit left another one. After merges in both directions there can be more than one. */
export async function mergeBases(folder, a, b) {
  if (a === b) return [a]
  // One that has nothing alone is a part of the other one.
  const known = answers.get(questionIn(folder, howFar(a, b)))
  const way = known && readApart(known, a, b)
  if (way && !(way.onlyA && way.onlyB)) return [way.onlyA ? b : a]
  return linesOf(await gitOnce(folder, ['merge-base', '--all', a, b]))
}
const linesOf = (text) => (text ?? '').split('\n').filter(Boolean)

/** The same for when one is enough, as Git picks it. Null when they have nothing in common. */
export const mergeBase = async (folder, a, b) => (await mergeBases(folder, a, b))[0] ?? null
/** Whether a commit is part of what leads to another one. */
export const isBefore = async (folder, a, b) => (await mergeBase(folder, a, b)) === a

/**
 * The commit where some work left one of these others. In a repository with a develop branch, that can be
 * the one it came from, so the closest of them wins. Null when they have nothing in common.
 */
export async function startOf(folder, head, tips) {
  const bases = [...new Set((await Promise.all(tips.filter(Boolean).map((tip) => mergeBase(folder, tip, head)))).filter(Boolean))]
  if (bases.length < 2) return bases[0] ?? null
  return linesOf(await gitOnce(folder, ['merge-base', '--independent', ...bases]))[0] ?? bases[0]
}

/**
 * Where a pull request started, and whether that's sure. What it adds is what GitHub doesn't have in the other
 * branch yet, and this computer can have something else there.
 * @param {object} pull With `toRemotes`, the names that its repository has here. `baseHead` is null when nobody
 *   fetched that commit yet, and then `commits` can have the ones that are new, as GitHub sees it.
 * @returns {Promise<{ base: string, starts: string[], isSure: boolean } | null>} Null when this computer doesn't have
 *   that branch. There can be several `starts`. Nothing before any of them is new, but files can only be compared with
 *   one, and GitHub can take another one than `base`.
 */
export async function startOfPull(look, head, pull) {
  const { folder } = look
  const starts = pull.baseHead ? await mergeBases(folder, head, pull.baseHead) : await startsOf(folder, pull)
  // GitHub's list is only about what's in the pull request.
  if (starts.length && (pull.baseHead || head === pull.head)) return { base: starts[0], starts, isSure: starts.length === 1 }
  // This is how it was at the last fetch.
  const tips = await Promise.all(pull.toRemotes.map((remote) => look.tipOf(`refs/remotes/${remote}/${pull.into}`)))
  const base = await startOf(folder, head, [...starts, ...tips])
  return base && { base, starts: [base], isSure: false }
}

/**
 * The places where a pull request left the other branch, from the commits that are new in it. Everything before those is
 * in the other branch, so these are the newest commits that aren't new. None when that can't be found out here.
 */
async function startsOf(folder, { isHere, head, commits }) {
  if (!isHere || !commits) return []
  if (!commits.length) return [head]
  const parents = commits.includes(head) ? await parentsOf(folder, commits) : []
  const before = [...new Set(parents)].filter((id) => !commits.includes(id))
  return before.length < 2 ? before : linesOf(await gitOnce(folder, ['merge-base', '--independent', ...before]))
}

const parentsOf = async (folder, commits) => (await gitOnce(folder, ['log', '--no-walk=unsorted', '--no-show-signature', '--format=%P', ...commits, '--']))?.split(/\s+/).filter(Boolean) ?? []

/** Whether two commits have exactly the same files. */
export async function hasSameFiles(folder, a, b) {
  const [first, second] = linesOf(await gitOnce(folder, ['rev-parse', `${a}^{tree}`, `${b}^{tree}`]))
  return Boolean(first) && first === second
}

/**
 * Whether some work has a change that another commit doesn't have. After somebody wrote it again, it's still the same
 * change. A merge only has one of its own when somebody did something in the middle of it. When Git doesn't answer,
 * nobody can say that there's nothing more.
 */
export async function hasMoreThan(folder, { base, head }, other) {
  const [changes, merges] = await Promise.all([
    gitOnce(folder, ['cherry', other, head, base]),
    gitOnce(folder, ['log', '--merges', '--cc', '--no-ext-diff', '--no-textconv', '--no-show-signature', '--format=', head, ...notIn(base), '--'])
  ])
  if (changes === null || merges === null || /^\+/m.test(changes) || merges.trim() !== '') return true
  // Git doesn't count spaces when it says that two commits are the same, and they can be all that somebody changed.
  const mine = [...changes.matchAll(/^- (\w+)$/gm)].map(([, id]) => id)
  if (!mine.length) return false
  const same = linesOf(await gitOnce(folder, ['rev-list', '--no-merges', '--cherry-mark', `${other}...${head}`, ...notIn(base)])).filter((line) => line.startsWith('=')).map((line) => line.slice(1))
  const all = await gitOnce(folder, ['-c', 'log.showRoot=true', 'log', '--no-walk=unsorted', '--no-show-signature', '--format=%x00commit %H%x00', ...PLAIN_DIFF, ...new Set([...mine, ...same]), '--'],
    (text) => text.split(/\0commit (\w+)\0/).flatMap((part, index, parts) => (index % 2 ? [`${part} ${marksOf(parts[index + 1])}`] : [])).join('\n'))
  const known = new Map(linesOf(all).map((line) => line.split(' ')).map(([id, exact, again]) => [id, { from: `${id}^`, to: id, exact, again }]))
  const theirs = same.filter((id) => known.has(id) && !mine.includes(id)).map((id) => known.get(id))
  const isSame = async (one, their) => one.exact === their.exact || (one.again === their.again && isPartOf(folder, one, their))
  const found = await Promise.all(mine.map(async (id) => known.has(id) && (await Promise.all(theirs.map((their) => isSame(known.get(id), their)))).includes(true)))
  return found.includes(false)
}

/**
 * Whether everything that changes from one commit `to` another is also in a second change, in exactly the same way. That
 * one can be about more files. Other people can have changed the same files in between, and what they did has to look the
 * same before and after both, line by line. When a file has the same lines twice, only that says which of them it is.
 */
export async function isPartOf(folder, one, other) {
  const paths = (await gitOnce(folder, ['diff-tree', '-r', '-z', '--name-only', '--no-renames', one.from, one.to]))?.split('\0').filter(Boolean)
  if (!paths?.length) return Boolean(paths)
  const [before, after] = await Promise.all(['from', 'to'].map((when) => gitOnce(folder, ['--literal-pathspecs', 'diff-tree', ...PLAIN_DIFF, '-U0', one[when], other[when], '--', ...paths], marksOf)))
  return before !== null && after !== null && before.split(' ')[1] === after.split(' ')[1]
}

const PLAIN_DIFF = ['-p', '--full-index', '--no-ext-diff', '--no-textconv', '--no-renames']

/**
 * Two marks for what's different: one of exactly this, and one that stays the same when somebody does it again while
 * other people change the same files. Then it doesn't count which version of a file it is, and where in it something is.
 * When a file has no text, the version is all that Git says about it.
 */
function marksOf(text) {
  const exact = text.replace(/^\n+|\n+$/g, '')
  const again = exact.split(/^(?=diff --git )/m).map((file) => (/^Binary files /m.test(file) ? file : file.replace(/^index .*\n/gm, '').replace(/^@@ .*$/gm, '@@')))
  return [exact, again.join('')].map((some) => createHash('sha1').update(some).digest('hex')).join(' ')
}

/** The newest commit of a branch that somebody merged here, see `mergesInto`. Null when that merge brought several of them. */
export async function tipOfMerged(folder, { head, isForward }) {
  if (isForward) return head
  const [, tip, ...others] = await parentsOf(folder, [head])
  return tip && !others.length ? tip : null
}

/** How many commits each of two commits has that the other one doesn't. Null when one isn't on this computer. */
export async function apart(folder, a, b) {
  if (a === b) return { onlyA: 0, onlyB: 0 }
  const counts = await gitOnce(folder, howFar(a, b))
  return counts && readApart(counts, a, b)
}
/** It's the same question from both sides, so Git only hears one of them. */
const howFar = (a, b) => ['rev-list', '--left-right', '--count', [a, b].sort().join('...')]
function readApart(counts, a, b) {
  const [first, second] = counts.trim().split('\t').map(Number)
  return a < b ? { onlyA: first, onlyB: second } : { onlyA: second, onlyB: first }
}
/** Starting Git takes long on Windows, so nobody has to ask for what it said already. */
function keepApart(folder, a, b, { ahead, behind }) {
  if (ahead !== undefined) keep(questionIn(folder, howFar(a, b)), (a < b ? [ahead, behind] : [behind, ahead]).join('\t'))
}

/** Every commit that isn't in any of the others, the newest first. `mark` stays the same when somebody writes it again. */
async function historyOf(folder, others, head) {
  const text = await gitOnce(folder, ['log', '--topo-order', '--no-show-signature', '--format=%H%x1f%P%x1f%ae %at', head, ...notIn(...others), '--'])
  return (text ?? '').split('\n').filter(Boolean).map((line) => {
    const [id, parents, mark] = line.split('\x1f')
    return { id, parent: parents.split(' ')[0] || null, mark }
  })
}

/**
 * Where the commits between two others are on a branch, after somebody wrote them again: with a rebase, or by
 * amending one. Who made them and when stays the same. Null when none of them is there.
 */
export async function writtenAgain(folder, { base, end }, head) {
  const start = await mergeBase(folder, base, head)
  if (!start) return null
  const before = new Set((await historyOf(folder, [base], end)).map(({ mark }) => mark))
  const again = (await historyOf(folder, [start], head)).filter(({ mark }) => before.has(mark))
  return again.length ? { base: again.at(-1).parent, end: again[0].id } : null
}

/**
 * Which commits a repository has, by its folder. The ones that it doesn't have can come with the next fetch, and another
 * repository in the same place has others.
 */
const commitsHere = new Map()
const identities = new Map()
function forgetMissing({ folder, identity }) {
  denied.delete(folder)
  if (identities.get(folder) !== identity) commitsHere.delete(folder)
  identities.set(folder, identity)
  const known = commitsHere.get(folder) ?? new Map()
  for (const [id, isHere] of known) if (!isHere) known.delete(id)
}

/**
 * Finds out which of these commits this computer has. That's one question for all of them: there are several
 * for each finished change, and after a while Git throws them away.
 * @returns {Promise<(id: string | null) => boolean>}
 */
export async function hasCommits(folder, ids) {
  const known = commitsHere.get(folder) ?? new Map()
  commitsHere.set(folder, known)
  const unknown = [...new Set(ids)].filter((id) => /^[0-9a-f]{40,64}$/.test(id) && !known.has(id))
  if (unknown.length) {
    const kinds = (await git(folder, ['cat-file', '--batch-check=%(objecttype)'], `${unknown.join('\n')}\n`))?.split('\n') ?? []
    unknown.forEach((id, index) => known.set(id, kinds[index] === 'commit'))
  }
  return (id) => known.get(id) ?? false
}

/** The most commits it lists for one branch. */
const MOST_COMMITS = 100
const notIn = (...ids) => ids.filter(Boolean).map((id) => `^${id}`)

/** The newest commits that aren't in any of the others. */
async function commitsAfter(folder, starts, head) {
  const format = '%H%x1f%an%x1f%ct%x1f%s%x1f%(trailers:key=Co-authored-by,valueonly,separator=%x1d)'
  // Some people want to see signatures or another encoding in their terminal. Here, that would only get in the way.
  const text = await gitOnce(folder, ['log', '-z', '--no-show-signature', '--encoding=UTF-8', `--max-count=${MOST_COMMITS}`, `--format=${format}`, head, ...notIn(...starts), '--'])
  return (text ?? '').split('\0').filter(Boolean).map((line) => {
    const [id, author, date, title, others] = line.split('\x1f')
    return { id, title, author, date: Number(date) * 1000, agents: agentsIn(others) }
  })
}

/** Agents usually sign their commits. It's the only trace of them that stays in a repository. */
const AGENTS = { Claude: /\bclaude\b|@anthropic\.com/i, Codex: /\bcodex\b|@openai\.com/i, Cursor: /\bcursor/i, Copilot: /\bcopilot\b/i, Gemini: /\bgemini\b/i }
const agentsIn = (trailers) => Object.keys(AGENTS).filter((name) => AGENTS[name].test(trailers ?? ''))

// ---- What changed ------------------------------------------------------------------------------

/** Differences as Git itself sees them, never through a program that someone set up to show them. */
const DIFF = ['--literal-pathspecs', 'diff', '--no-ext-diff', '--no-textconv', '--no-color', '--find-renames']

/**
 * What `git diff` compares. `from` is a commit or 'index', and `to` a commit, 'index', or null for the
 * files as they are on disk.
 */
const between = ({ from, to }) => (from === 'index' ? [] : to === 'index' ? ['--cached', from] : to ? [from, to] : [from])
const isFixed = ({ from, to }) => from !== 'index' && Boolean(to) && to !== 'index'

const NO_BLOB = /^0+$/

/** Reads what `git diff --raw --numstat -z` answers. */
export function readChanges(text) {
  const files = []
  const byPath = new Map()
  const parts = text.split('\0')
  for (let i = 0; i < parts.length; i++) {
    if (parts[i].startsWith(':')) {
      const [mode, modeNow, before, after, status] = parts[i].slice(1).split(' ')
      const from = /^[RC]/.test(status) ? parts[++i] : null
      const path = parts[++i]
      // With conflicts, Git says so first and then what's different. `git status` already said it.
      if (status === 'U') continue
      const file = { path, from, status: status[0], added: 0, removed: 0, isBinary: false, isSameMode: mode === modeNow, before: NO_BLOB.test(before) ? null : before, after: NO_BLOB.test(after) ? null : after }
      files.push(file)
      byPath.set(path, file)
    } else if (parts[i]) {
      const [added, removed, name] = parts[i].split('\t')
      const path = name || parts[i + 2]
      if (!name) i += 2
      const file = byPath.get(path)
      if (!file) continue
      file.isBinary = added === '-'
      file.added = Number(added) || 0
      file.removed = Number(removed) || 0
    }
  }
  return files
}

/** What Git says is different. Between two commits, that never changes. */
const compare = (at, range, args) => (isFixed(range) ? gitOnce(at.folder, [...DIFF, ...args]) : gitHere(at, [...DIFF, ...args]))

/** The files that differ, without the ones Git doesn't know yet. Null when Git can't compare. */
export async function filesBetween(at, range, { withRenames = true } = {}) {
  const text = await compare(at, range, ['--raw', '--numstat', '-z', '--no-abbrev', withRenames ? '--find-renames' : '--no-renames', ...between(range), '--'])
  return text === null ? null : readChanges(text)
}

/** The tree of a repository without files, to compare with when there's nothing older. */
export const emptyTree = async (folder) => (await gitOnce(folder, ['hash-object', '-t', 'tree', '--stdin']))?.trim() ?? null

/** What isn't committed changes without a commit, so this remembers what it looked like. */
const looseWork = new Map()

/**
 * Everything one branch changes. What isn't committed belongs to it while it's checked out, because
 * that's where an agent's work starts.
 *
 * A file can be back to how it was while a commit or the index still changes it. It stays in the list,
 * with `isUndone`, because the pull request will have it. For `starts`, see `startOfPull`.
 */
export async function workOn(look, { base, starts = [base], head, isCheckedOut }) {
  const { folder } = look
  const loose = isCheckedOut ? look.files : []
  const from = base ?? (await emptyTree(folder))
  if (!from) return null
  const commits = head && head !== base ? await commitsAfter(folder, starts, head) : []
  const others = commits.length < MOST_COMMITS ? null : await gitOnce(folder, ['rev-list', `--skip=${MOST_COMMITS}`, head, ...notIn(...starts), '--'])
  const inCommits = commits.length ? await filesBetween(look, { from, to: head }) : []
  if (!inCommits) return null
  for (const file of inCommits) file.isLoose = false
  const work = { base: from, head, commits, otherCommits: others?.split('\n').filter(Boolean) ?? [], inCommits, files: inCommits }
  if (loose.length) {
    const disk = filesIn(look)
    const mark = JSON.stringify([look.identity, from, head, loose, loose.map(({ path }) => disk.mark(path))])
    const key = `${folder}\n${from === head}`
    const known = looseWork.get(key)
    const files = known?.mark === mark ? known.files : await withLoose(look, from, inCommits, loose)
    if (!files) return null
    looseWork.set(key, { mark, files })
    work.files = files
  }
  return { ...work, files: work.files.map((file) => ({ ...file })) }
}

/** What isn't committed, against the last commit and not against where the branch started. Null when Git can't compare. */
export const sinceLastCommit = async (look) => (await workOn(look, { base: look.head, head: look.head, isCheckedOut: true }))?.files ?? null

async function withLoose(look, from, inCommits, loose) {
  const [isNew, isConflict] = ['isNew', 'isConflict'].map((kind) => new Set(loose.filter((file) => file[kind]).map(({ path }) => path)))
  const byName = new Map(loose.map((file) => [file.path, file]))
  // Next to the last commit, a new name only counts when `git status` has it too. Otherwise two files that are staged apart
  // could become one here. And one with conflicts stays a file of its own, whatever else has its text.
  const isAlone = from === look.head
  const isWrong = ({ path, from: old }) => old && (isNew.has(old) || isConflict.has(old) || (isAlone && old !== byName.get(path)?.from))
  let onDisk = await filesBetween(look, { from, to: null }, { withRenames: !(isAlone && isConflict.size) })
  // Git also says that a file was renamed when it's still there, but not in the index anymore.
  if (onDisk?.some(isWrong)) onDisk = await filesBetween(look, { from, to: null }, { withRenames: false })
  if (!onDisk) return null
  const names = new Set(loose.flatMap(namesOf))
  // Everything that has to do with a loose file, also by a name that it had before. All the rest is as it's
  // committed, even when Git says something else because somebody saved it again.
  const around = new Set(names)
  const isAround = (file) => namesOf(file).some((name) => around.has(name))
  for (let before = -1; before !== around.size;) {
    before = around.size
    for (const file of [...onDisk, ...inCommits]) if (isAround(file)) for (const name of namesOf(file)) around.add(name)
  }
  const files = [...inCommits.filter((file) => !isAround(file)), ...onDisk.filter(isAround)]
  // Git calls a file deleted when it's still on the disk, but not in the index anymore.
  const deleted = new Map(files.filter(({ status }) => status === 'D').map((file) => [file.path, file]))
  for (const { path } of loose.filter(({ isNew }) => isNew)) {
    if (deleted.has(path)) Object.assign(deleted.get(path), { status: 'M', added: 0, removed: 0, isReplaced: true, isSameMode: true })
    else files.push(newFile(path))
  }
  const isThere = new Set(files.flatMap(namesOf))
  for (const file of inCommits) if (!isThere.has(file.path)) files.push({ ...file, from: null, status: file.from ? 'A' : file.status, added: 0, removed: 0, isUndone: true })
  for (const file of files) isThere.add(file.path)
  for (const { path } of loose) if (!isThere.has(path)) files.push({ ...knownFile(path), isUndone: true })
  const committed = new Map(inCommits.map((file) => [file.path, file]))
  for (const file of files) {
    file.isLoose = namesOf(file).some((name) => names.has(name))
    file.isConflict = byName.get(file.path)?.isConflict ?? false
    if (!file.isLoose) file.after ??= committed.get(file.path)?.after ?? null
  }
  await readLoose(look, files, byName)
  return files.sort(byPath)
}

const newFile = (path) => ({ path, from: null, status: 'A', added: 0, removed: 0, isBinary: false, before: null, after: null, isUntracked: true })
/** One that Git has something to say about, but no difference to show. */
const knownFile = (path) => ({ ...newFile(path), status: 'M', isUntracked: false })

/**
 * What isn't committed: what's ready for the next commit, what isn't, and what has conflicts. The same
 * file can be in the first two, with different changes. Without renames, the old name is a file of its own.
 */
export async function looseFiles(look, { withRenames = true } = {}) {
  const { folder, head, files } = look
  const from = head ?? (await emptyTree(folder))
  const some = (kind, range, how) => (files.some((file) => file[kind]) ? filesBetween(look, range, how) : [])
  const [staged, unstaged, all] = await Promise.all([
    some('isStaged', { from, to: 'index' }, { withRenames }),
    // One with conflicts stays a file of its own, whatever else has the same text. See `addGone`.
    some('isUnstaged', { from: 'index', to: null }, { withRenames: withRenames && !files.some(({ isConflict }) => isConflict) }),
    some('isConflict', { from, to: null }, { withRenames: false })
  ])
  if (!staged || !unstaged || !all || isMoved(look)) return null
  const pathsOf = (kind) => files.filter((file) => file[kind]).map(({ path }) => path)
  const withConflicts = new Set(pathsOf('isConflict'))
  // Only the line about a new name says that the old one is gone from the disk.
  const oldNames = files.filter(({ from, state }) => from && state[1] === 'R').map(({ from: old }) => old)
  const isUnstaged = new Set([...pathsOf('isUnstaged'), ...oldNames])
  // Against the index, Git compares these with both sides at once, and nobody can read that.
  const conflicts = [...withConflicts].map((path) => ({ ...(all.find((file) => file.path === path) ?? knownFile(path)), isConflict: true }))
  const changed = unstaged.filter((file) => !withConflicts.has(file.path) && namesOf(file).some((name) => isUnstaged.has(name)))
  const found = { conflicts, staged, unstaged: [...changed, ...pathsOf('isNew').map(newFile)].sort(byPath) }
  const everything = Object.values(found).flat()
  for (const file of everything) file.isLoose = true
  await readLoose(look, [...conflicts, ...found.unstaged], new Map(files.map((file) => [file.path, file])))
  return found
}

/** Past these it stops reading files, and only says that they're there. */
const MOST_FILES_READ = 400
const MOST_BYTES_MARKED = 50 * 1024 * 1024
/** Each of these is a question of its own. */
const MOST_REPLACED = 20

/**
 * Finds out what Git doesn't say about files that aren't committed. Each one gets the ID that Git would give it,
 * so committing it doesn't look like a change.
 * @param {Map<string, object>} byName What `git status` said about them.
 */
async function readLoose(look, files, byName) {
  // A folder can have become a link while Git was comparing.
  const disk = filesIn(look)
  const loose = files.filter(({ isLoose, status }) => isLoose && status !== 'D')
  const isReal = ({ path, from }) => !disk.isBehindLink(path) && !(from && disk.isBehindLink(from))
  // Windows lets Git follow some kinds of links, and what's behind one belongs to somebody else.
  for (const file of files) if (file.isLoose && !isReal(file)) Object.assign(file, { added: 0, removed: 0, isLinked: true })
  await Promise.all(loose.filter(({ isUntracked, isLinked }) => isUntracked && !isLinked).map(async (file, index) => {
    const content = index < MOST_FILES_READ ? await disk.read(file.path) : null
    if (content === null) file.isLarge = true
    else if (isBinary(content)) file.isBinary = true
    else file.added = linesIn(content)
  }))

  const without = loose.filter(({ after }) => !after)
  for (const file of without) {
    file.after = byName.get(file.path)?.idOnDisk ?? null
    // Git compared the file with the text that LFS keeps for the old one. Nobody wants to read that.
    if (file.after && !file.isUntracked) Object.assign(file, { added: 0, removed: 0, isBinary: true, isInLfs: true })
  }
  const canRead = ({ path }) => {
    const found = path.includes('\n') ? null : disk.stat(path)
    return found?.isFile() && found.size <= MOST_BYTES_MARKED
  }
  const readable = without.filter(({ after }) => !after).slice(0, MOST_FILES_READ).filter(canRead)
  const ids = readable.length ? ((await gitHere(look, ['hash-object', '--stdin-paths'], `${readable.map(({ path }) => path).join('\n')}\n`))?.trim().split('\n') ?? []) : []
  if (ids.length === readable.length) readable.forEach((file, index) => (file.after = ids[index]))
  for (const file of without) file.after ??= disk.mark(file.path)

  // Git isn't sure about a file when the index has something else, so it can still say that this one is different.
  for (const file of loose) if (file.after === file.before && file.isSameMode && !file.from) Object.assign(file, { added: 0, removed: 0, isUndone: true })
  const replaced = loose.filter(({ isReplaced, isUndone, isInLfs, isLinked }) => isReplaced && !isUndone && !isInLfs && !isLinked)
  await Promise.all(replaced.map(async (file, index) => {
    const answer = index < MOST_REPLACED ? await gitHere(look, [...DIFF, '--raw', '--numstat', '-z', '--no-abbrev', file.before, '--', file.path]) : null
    const [now] = answer ? readChanges(answer) : []
    if (now) Object.assign(file, { added: now.added, removed: now.removed, isBinary: now.isBinary })
    else file.isLarge = true
  }))
}

const isBinary = (content) => content.subarray(0, 8000).includes(0)

function linesIn(content) {
  if (!content.length) return 0
  let lines = content.at(-1) === 10 ? 0 : 1
  for (const byte of content) if (byte === 10) lines++
  return lines
}

/** Orca carries at most a megabyte from the worker to a page, and the text gets longer on the way. */
const MOST_PATCH_BYTES = 900_000
const isTooMuch = (text) => text.length > MOST_PATCH_BYTES || Buffer.byteLength(JSON.stringify(text)) > MOST_PATCH_BYTES

/**
 * What changed in one file, as a patch.
 * @param {{ folder: string, identity: string }} at Where the file is: a look, or a piece of work.
 * @param {number} context How many unchanged lines it shows around each change.
 * @returns {Promise<{ text: string, isTooLarge?: boolean, isBinary?: boolean, isLinked?: boolean, isMissing?: boolean }>}
 */
export async function patchOf(at, range, file, context = 3) {
  const isBehindLink = () => range.to === null && namesOf(file).some(filesIn(at).isBehindLink)
  if (range.to === null) {
    if (isMoved(at)) return { text: '', isMissing: true }
    if (isBehindLink()) return { text: '', isLinked: true }
    if (file.isUntracked) return patchOfNewFile(filesIn(at), file)
    if (file.isInLfs) return { text: '', isBinary: true }
  }
  // Git doesn't look for this one on the disk, unless somebody asks about nothing else.
  const what = file.isReplaced ? [file.before, '--', file.path] : [...between(range), '--', ...namesOf(file)]
  const text = await compare(at, range, [`--unified=${context}`, ...what])
  if (text === null) return { text: '', isMissing: true }
  // It can have become one while Git was reading.
  if (isBehindLink()) return { text: '', isLinked: true }
  return isTooMuch(text) ? { text: '', isTooLarge: true } : { text }
}

/** Git only compares files that it knows, so a new one is written out by hand. */
async function patchOfNewFile(disk, { path }) {
  const content = await disk.read(path)
  if (content === null) return { text: '', isTooLarge: true }
  if (isBinary(content)) return { text: '', isBinary: true }
  const lines = content.toString('utf8').split('\n')
  const endsWithNewLine = lines.at(-1) === ''
  if (endsWithNewLine) lines.pop()
  if (!lines.length) return { text: '' }
  const end = endsWithNewLine ? '' : '\\ No newline at end of file\n'
  const text = `@@ -0,0 +1,${lines.length} @@\n${lines.map((line) => `+${line}\n`).join('')}${end}`
  return isTooMuch(text) ? { text: '', isTooLarge: true } : { text }
}
