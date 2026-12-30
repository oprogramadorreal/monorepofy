// Real Git repositories in a temporary folder, the way that people, agents and Orca leave them.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { after } from 'node:test'
import { identityOf } from '../src/disk.mjs'
import { lookAt, workOn } from '../src/git.mjs'
import { groupsIn } from '../src/groups.mjs'
import { Session } from '../src/session.mjs'

const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'monorepofy-test-')))
// The tests get a home folder of their own, and nobody answers unless a test says who.
process.env.HOME = process.env.USERPROFILE = join(root, 'home')
process.env.GH_PATH = join(root, 'no-gh')
process.env.ORCA_CLI_COMMAND = join(root, 'no-orca')
mkdirSync(process.env.HOME)
// Windows deletes nothing that a program still has open, and a browser needs a moment to end.
after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10 }))

let folders = 0
export function newFolder(name = 'folder') {
  const folder = join(root, String(++folders), name)
  mkdirSync(folder, { recursive: true })
  return folder
}

export const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trimEnd()

export function write(folder, file, text) {
  const path = join(folder, file)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
  return path
}

export const read = (folder, file) => readFileSync(join(folder, file), 'utf8')
export const remove = (path) => rmSync(path, { recursive: true, force: true, maxRetries: 5 })
export const home = process.env.HOME

/** Nobody makes two commits in the same second, but a fast computer does. */
let madeAt = Math.floor(Date.now() / 1000) - 1_000_000

/** Commits everything that's there, and answers with the commit. */
export function commit(folder, files = {}, message = 'Change something') {
  for (const [file, text] of Object.entries(files)) write(folder, file, text)
  git(folder, 'add', '-A')
  git(folder, 'commit', '-qm', message, `--date=${++madeAt} +0000`)
  return git(folder, 'rev-parse', 'HEAD')
}

const CONFIG = `[user]
	name = Test
	email = test@example.com
[commit]
	gpgsign = false
[core]
	autocrlf = false
[gc]
	auto = 0
[maintenance]
	auto = false
`

export const APP = 'one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\n'

let template
/** Built once and then copied, because Git is slow to start on Windows. */
function templateRepo() {
  if (template) return template
  const folder = newFolder('template')
  git(folder, 'init', '-qb', 'main')
  const config = join(folder, '.git', 'config')
  writeFileSync(config, `${readFileSync(config, 'utf8')}${CONFIG}`)
  commit(folder, { 'app.js': APP, 'docs/guide.md': '# Guide\n' }, 'Start')
  return (template = folder)
}

/** A repository with one commit on main. Its remote has the same one, at an address that nobody visits. */
export function newRepo(folder, { url = `https://github.com/example/${folder.split(/[\\/]/).at(-1)}.git` } = {}) {
  cpSync(templateRepo(), folder, { recursive: true })
  if (!url) return folder
  const config = join(folder, '.git', 'config')
  writeFileSync(config, `${readFileSync(config, 'utf8')}[remote "origin"]\n\turl = ${url}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n`)
  push(folder, 'main')
  write(folder, '.git/refs/remotes/origin/HEAD', 'ref: refs/remotes/origin/main\n')
  return folder
}

/**
 * Gives a repository a remote that's really there, in another folder on this disk, and somebody else who works with it.
 * @returns {{ remote: string, theirs: string, pushTheirs: (branch: string, files: object) => string }} The last one makes
 *   a commit there, pushes it, and says which one it is.
 */
export function newRemote(folder) {
  const remote = join(newFolder('remotes'), `${basename(folder)}.git`)
  const theirs = join(newFolder('theirs'), basename(folder))
  git(folder, 'clone', '-q', '--bare', folder, remote)
  git(folder, 'remote', 'set-url', 'origin', remote)
  git(folder, 'clone', '-q', remote, theirs)
  const config = join(theirs, '.git', 'config')
  writeFileSync(config, `${readFileSync(config, 'utf8')}${CONFIG}`)
  return {
    remote,
    theirs,
    pushTheirs(branch, files) {
      if (git(theirs, 'branch', '--show-current') !== branch) git(theirs, 'switch', '-q', ...(git(theirs, 'branch', '-a', '--list', branch, `origin/${branch}`) ? [branch] : ['-c', branch]))
      const head = commit(theirs, files)
      git(theirs, 'push', '-q', '-u', 'origin', branch)
      return head
    }
  }
}

/** Leaves what a push leaves behind: this computer knows that the remote has the branch. */
export function push(folder, branch, as = branch) {
  git(folder, 'update-ref', `refs/remotes/origin/${as}`, `refs/heads/${branch}`)
}

/** A repository with a branch to work on, and the commit where it starts. */
export function newFeature() {
  const folder = newRepo(join(newFolder(), 'api'))
  git(folder, 'switch', '-qc', 'feature')
  return { folder, base: git(folder, 'rev-parse', 'main') }
}

/** A folder as right after a look at it, with the checkouts of these repositories in it. */
export const asSeen = (folder, names = []) => ({ folder, identity: identityOf(folder), checkouts: names.map((name) => asSeen(join(folder, name))) })

/** What's different now, by path. */
export async function seen(folder, base, more = {}) {
  const look = await lookAt(folder)
  const work = await workOn(look, { base, head: look.head, isCheckedOut: true, ...more })
  return { look, work, files: Object.fromEntries(work.files.map((file) => [file.path, file])) }
}

/** A folder that isn't a repository, with these repositories in it. */
export function manyRepos(...names) {
  const folder = newFolder('shop')
  for (const name of names) newRepo(join(folder, name))
  return folder
}

/** The multi-repo projects in Orca, as `projectsInOrca` answers them. */
export const orcaProjects = []

/** Makes a folder one of them, with everything that's in it. */
export function orcaProject(folder, { members = readdirSync(folder).map((name) => join(folder, name)) } = {}) {
  let project = orcaProjects.find((item) => item.folder === folder)
  if (!project) orcaProjects.push((project = { id: `project-${orcaProjects.length}`, name: basename(folder), folder, members: members.map((path) => ({ name: basename(path), folder: path, remote: null, base: null, about: null })) }))
  return project
}

/**
 * The same when each of these is a project of its own there, and all of them are in one group. `others` are projects that
 * aren't in it.
 */
export const orcaGroup = (folders, { id = 'shop', others = [] } = {}) => groupsIn([...folders, ...others].map((folder) => ({ name: basename(folder), folder: resolve(folder), group: folders.includes(folder) ? id : null, isGit: true })), home)

/** What Orca does for a new workspace in one of them: a worktree of only that one, in a folder far away. */
export function newWorktree(repo, branch) {
  const folder = join(newFolder(basename(repo)), branch.replaceAll('/', '-'))
  git(repo, 'worktree', 'add', '-qb', branch, folder, 'main')
  return folder
}

/**
 * What Orca does for a new workspace in a multi-repo project: a worktree of each one, on the same branch. `from` is
 * where the original of one is that isn't in the folder.
 */
export function newTask(folder, branch, names, { id = `task-${folders}`, project = orcaProject(folder).id, from = {} } = {}) {
  const task = newFolder(branch.replaceAll('/', '-'))
  const sourceOf = (name) => from[name] ?? join(folder, name)
  for (const name of names) git(sourceOf(name), 'worktree', 'add', '-qb', branch, join(task, name), 'main')
  const members = names.map((name) => ({ memberId: name, displayName: name, kind: 'git', sourcePath: sourceOf(name), checkoutPath: join(task, name), relativePath: name, branch }))
  writeFileSync(join(task, '.orca-task-folder.json'), JSON.stringify({ id, projectId: project, taskRootPath: task, branchName: branch, members, extraRoots: [] }))
  return task
}

/** A pull request, as `askPulls` answers it. */
export const pull = (more = {}) => ({
  number: 1, title: 'A pull request', url: 'https://github.com/example/api/pull/1', state: 'open',
  checks: { state: 'passed', failed: [] }, review: 'none', hasConflicts: false, canMerge: 'yes',
  into: 'main', baseHead: null, branch: 'feature', head: null, repo: 'example/api', from: 'example/api', isOwn: true, added: 1, removed: 0, files: 1,
  createdAt: 1000, endedAt: null, mergedAs: null, updatedAt: 1000, ...more
})

/**
 * Answers for GitHub. `pulls` has a list for each repository, by its name there. As there, nobody hears about the ones
 * that aren't from a branch that the question is about, except for what the person has open.
 */
export const gitHub = (pulls, { visibility = 'private' } = {}) => async (wanted, { withOwn = true } = {}) => ({
  repos: new Map(wanted.filter(({ slug }) => pulls[slug]).map(({ slug, branches }) => [slug, {
    name: slug,
    visibility: visibility[slug] ?? visibility,
    pulls: pulls[slug].filter(({ branch, isOwn, state }) => branches.includes(branch) || (withOwn && isOwn && ['open', 'draft'].includes(state)))
  }])),
  missing: wanted.filter(({ slug }) => !pulls[slug]).map(({ slug }) => slug),
  problem: null
})

/** A session that asks nobody: GitHub says this, and Orca only has the projects from above. GitHub doesn't say which commits are new. */
export const openSession = (folder, pulls = {}, more = {}) => new Session(folder, { ask: gitHub(pulls), askCommits: async (some) => some.map(() => null), projects: async () => orcaProjects, ...more })

/** Every change as one line for each of its parts. */
export const linesOf = ({ changes }) => changes.map(({ parts }) => parts.map(({ repo, branch, how, files, place }) => `${repo} ${branch} ${how} ${files.map(({ path }) => path)}${place ? ` in ${place.kind}` : ''}`))

/** Saves what Adversarial Collab would know about a task. */
export function saveRun({ id = `run-${++folders}`, workspace, ...more }) {
  const run = { version: 1, id, title: 'Fix the answer', createdAt: Date.now(), workspace, goal: 'pr', status: 'running', lead: { agent: 'claude' }, reviewers: [{ letter: 'A', name: 'Reviewer A', agent: 'codex' }], maxRounds: 3, rounds: [], ...more }
  write(process.env.HOME, `.adversarial-collab/runs/${id}/run.json`, JSON.stringify(run))
  return run
}

/** What it writes down about a file that was there before the task. Without a state, that's a new one. */
export const markOf = (text, state = '?') => `${state} ${createHash('sha1').update(text).digest('hex')}`

export const isThere = existsSync

/** Puts a link to another folder where a folder was. This kind works for everybody on Windows, and is a plain link everywhere else. */
export function leadElsewhere(folder, to) {
  renameSync(folder, `${folder}-${++folders}`)
  symlinkSync(to, folder, 'junction')
}

/**
 * From now on, Node stands in for GitHub's command line, and always says this: an answer, or a text for
 * its error output. Gives a function that lists what it was asked, and with which options.
 */
export async function fakeGitHub(says, { then = says, fails = false } = {}) {
  const folder = newFolder('gh')
  const script = write(folder, 'gh.cjs', `const { argv, exit } = process
const { appendFileSync, readFileSync, writeSync } = require('fs')
if (argv.includes('graphql')) {
  const log = ${JSON.stringify(join(folder, 'asked'))}
  appendFileSync(log, JSON.stringify({ ...JSON.parse(readFileSync(0, 'utf8')), args: argv.slice(1) }) + '\\n')
  const isFirst = readFileSync(log, 'utf8').trim().split('\\n').length === 1
  const says = isFirst ? ${JSON.stringify(says)} : ${JSON.stringify(then)}
  if (typeof says === 'string') writeSync(2, says)
  else writeSync(1, JSON.stringify(says))
  exit(${fails ? 1 : 0})
}`)
  Object.assign(process.env, { GH_PATH: process.execPath, NODE_OPTIONS: `--require=${JSON.stringify(script.replaceAll('\\', '/'))}` })
  return () => readFileSync(join(folder, 'asked'), 'utf8').trim().split('\n').map((line) => JSON.parse(line))
}
