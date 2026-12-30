// The tools that agents get, over MCP. An agent can see the work in every repository, and say what its
// own change is about. Nothing here writes to a repository or to GitHub.
import { readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as sleep } from 'node:timers/promises'
import { isAt } from './changes.mjs'
import { describe } from './descriptions.mjs'
import { isRepository, isShared, reposIn } from './git.mjs'
import { isInside, isSame, wayTo } from './paths.mjs'
import { Problem } from './problem.mjs'
import { projectAt, readTask } from './project.mjs'
import { afterDescribing, relatedTexts, report } from './report.mjs'
import { Session } from './session.mjs'

/** Since 2026 every request says which version it speaks. Before that, both sides agreed on one at the start. */
const VERSIONS = ['2026-07-28']
const VERSIONS_WITH_START = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']
const META = 'io.modelcontextprotocol/'

const serverInfo = { name: 'monorepofy', title: 'Monorepofy', version: JSON.parse(readFileSync(new URL('../orca-plugin.json', import.meta.url), 'utf8')).version }

/** How long an agent can keep the list of tools. It only depends on the project. */
const LIST_IS_FRESH_MS = 5 * 60_000
/** An agent waits for this before it starts. Without an answer from Orca in time, the folder has to speak for itself. */
const PATIENCE_MS = 3000

/**
 * @param {{ input: NodeJS.ReadableStream, output: NodeJS.WritableStream, folder: string, others?: object, patienceMs?: number }} how
 *   `others` is what the session asks, for the tests.
 */
export function serve({ input, output, folder, others, patienceMs = PATIENCE_MS }) {
  const session = new Session(folder, others)
  const place = placeAt(folder, session, patienceMs).catch(() => null)
  /** The agent on the other side, when it said its name at the start. */
  let agent = null
  /** The change that it described last. */
  let last = null

  const send = (message) => output.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
  const fail = (id, code, message, data) => send({ id, error: { code, message, ...(data && { data }) } })

  const answers = {
    async initialize({ protocolVersion, clientInfo }) {
      agent = clientInfo?.name ?? null
      const version = VERSIONS_WITH_START.includes(protocolVersion) ? protocolVersion : VERSIONS_WITH_START[0]
      return { protocolVersion: version, capabilities: { tools: {} }, serverInfo, ...(await instructions()) }
    },
    'server/discover': async () => ({ supportedVersions: VERSIONS, capabilities: { tools: {} }, ...(await instructions()), ttlMs: LIST_IS_FRESH_MS, cacheScope: 'private' }),
    ping: async () => ({}),
    'tools/list': async (_, isNew) => ({ tools: (await place) ? TOOLS.map(({ run: _, ...tool }) => tool) : [], ...(isNew && { ttlMs: LIST_IS_FRESH_MS, cacheScope: 'private' }) }),
    async 'tools/call'({ name, arguments: said = {}, _meta }) {
      const tool = TOOLS.find((item) => item.name === name)
      if (!tool) throw Object.assign(new Error(`There's no tool called ${name}.`), { code: -32602 })
      try {
        await place
        // Orca says which chat this server is for, but not to every agent.
        const me = { by: nameOf(_meta?.[`${META}clientInfo`]?.name ?? agent), chat: process.env.ORCA_AGENT_SESSION_ID ?? null, last, remember: (id) => (last = id) }
        return { content: [{ type: 'text', text: await tool.run(said ?? {}, session, me) }] }
      } catch (error) {
        if (!(error instanceof Problem)) process.stderr.write(`${error.stack}\n`)
        return { content: [{ type: 'text', text: error.message }], isError: true }
      }
    }
  }

  async function instructions() {
    const here = await place
    return here ? { instructions: howTo(here) } : {}
  }

  createInterface({ input }).on('line', async (line) => {
    if (!line.trim()) return
    let message
    try {
      message = JSON.parse(line)
    } catch {
      return fail(null, -32700, "This isn't JSON.")
    }
    const { id, method, params } = message ?? {}
    // Without an ID, nobody waits for an answer.
    if (id === undefined || id === null) return
    const version = params?._meta?.[`${META}protocolVersion`]
    if (version !== undefined && !VERSIONS.includes(version)) return fail(id, -32022, 'Unsupported protocol version', { supported: VERSIONS, requested: version })
    if (!Object.hasOwn(answers, method)) return fail(id, -32601, `There's no method called ${method}.`)
    try {
      const isNew = version !== undefined || method === 'server/discover'
      const result = await answers[method](params ?? {}, isNew)
      send({ id, result: isNew ? { resultType: 'complete', ...result, _meta: { [`${META}serverInfo`]: serverInfo } } : result })
    } catch (error) {
      fail(id, error.code === -32602 ? error.code : -32603, error.message)
    }
  })
}

/**
 * The repositories where the agent works, as the panel knows them. Null when there aren't several, and then nobody needs
 * any of this. A single repository can be in a group with others, and only Orca knows that.
 */
async function placeAt(folder, session, patienceMs) {
  Object.assign(session, { group: null, told: null })
  const isLate = sleep(patienceMs, null, { ref: false })
  const projectOf = async (opened) => (await Promise.race([session.projectOf(opened).catch(() => null), isLate])) ?? (await projectAt(opened))
  // An agent can start somewhere in a repository. Without a group, what's in there is all that it's about.
  const around = repositoryAround(folder)
  const inGroup = around && (await projectOf(around))
  if (inGroup?.isGroup) Object.assign(session, { opened: around, group: inGroup.id, told: foldersOf(inGroup) })
  else if (around && !(await reposIn(folder)).length) return null
  const { here, repos, isGroup, group, folder: home } = inGroup?.isGroup ? inGroup : await projectOf(folder)
  const mine = repos.filter(({ checkout }) => checkout)
  return mine.length > 1 ? { here, repos: mine, task: await readTask(here), group: isGroup ? { ...group, home } : null } : null
}

function repositoryAround(folder) {
  for (let at = folder; ; at = dirname(at)) if (isRepository(at) || at === dirname(at)) return isRepository(at) ? at : null
}

/** Agents call themselves claude-code or codex-mcp-client. People don't. */
function nameOf(client) {
  if (!client) return null
  const known = { claude: 'Claude', codex: 'Codex', cursor: 'Cursor', gemini: 'Gemini', copilot: 'Copilot' }
  return known[Object.keys(known).find((name) => client.toLowerCase().includes(name))] ?? client.slice(0, 40)
}

const MOST_NAMES = 40

/** Every agent in the folder reads this before anything else, so it's short. */
function howTo({ here, repos, task, group }) {
  if (group) return howToInGroup({ repos, group })
  const all = repos.map(({ name, checkout }) => {
    const way = isInside(checkout, here) ? wayTo(checkout, here) : checkout
    return way === name ? name : `${name} (${way ? `in ${way}` : 'this folder itself'})`
  })
  const names = someOf(all)
  const where = repos.every(({ checkout }) => isInside(checkout, here)) ? 'folder' : 'project'
  const branch = task
    ? `Every repository here is already on ${task.branch ? `the branch ${task.branch}, which` : 'a branch that'} Orca made for this task. Stay on it.`
    : 'Before you edit, create a branch in each repository that you change, with the same name in all of them. Only stay on the branch that is there when the person wants that.'
  return `This ${where} holds ${repos.length} Git repositories that belong together: ${names}. Each one keeps its own branches, commits and pull requests. The person you work with follows them as one change, in Orca's Monorepofy panel.

When a task needs changes in more than one repository:
1. ${branch}
${REST}`
}

const someOf = (names) => (names.length > MOST_NAMES ? `${names.slice(0, MOST_NAMES).join(', ')} and ${names.length - MOST_NAMES} more` : names.join(', '))

const REST = `2. As soon as you know which repositories it takes, call describe_change: what the change is for, what each repository adds to it, and which ones have to be merged first. Call it again when that's different.
3. Once their pull requests are open, call related_pull_requests and add each text to the description of its pull request.

The changes tool shows what's going on in all of them, also in work that isn't yours. None of this asks you to commit, push or open a pull request: do that when the person wants it. If you only review or answer a question, don't describe anything.`

/** The same for an agent that is in one of them, while the others have workspaces of their own. Somebody can be at work in each. */
function howToInGroup({ repos, group: { mine, home, folder } }) {
  const others = repos.filter(({ name }) => name !== mine)
  const isUsual = ({ name, checkout }) => folder && isInside(checkout, home) && wayTo(checkout, home) === name
  const all = others.map((repo) => (isUsual(repo) ? repo.name : `${repo.name} (in ${repo.checkout})`))
  const where = others.some(isUsual) ? ` They're in ${home}, each in the folder with its name${others.every(isUsual) ? '' : ", unless it says something else here"}.` : ''
  return `This repository, ${mine}, is one of ${repos.length} Git repositories that belong together. The others are ${someOf(all)}.${where} Each one keeps its own branches, commits and pull requests. The person you work with follows them as one change, in Orca's Monorepofy panel.

When a task needs changes in more than one repository:
1. Before you edit, create a branch in each repository that you change, with the same name in all of them. When this one is already on a branch for the task, that's the name. Only work on the main branch when the person wants that.
   When another repository is already on that branch, that's where this work goes on. Otherwise somebody else can be at work in its folder, so look at it first, with git status. When it has files that aren't committed, or is on a branch that isn't its main one, leave it as it is, and make a worktree for your branch next to it.
${REST}

When you aren't allowed to read or write in the folder of another repository, ask the person for that. Don't look for a way around it.`
}

// ---- The tools ---------------------------------------------------------------------------------

const text = (description) => ({ type: 'string', description })

const TOOLS = [
  {
    name: 'changes',
    title: 'See the work in every repository',
    description: "Shows the changes that are going on in this project: what each repository adds, its branch, commits, files that aren't committed, pull request, checks and approvals, in the order they have to be merged, and what comes next. Look here before you start, so that you don't get in the way of other work, and before you say that you're done. It only reads.",
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: true },
    async run(_, session) {
      return report(await lookAgain(session))
    }
  },
  {
    name: 'describe_change',
    title: 'Say what a change is about',
    description: "Tells the person what your change across repositories is for and how its parts fit together. It uses the branch that each repository is on now, so create the branches first. Call it once you know which repositories the change takes, and again when something is different: what you leave out stays as it was. Something else gets other branches and another title, and the change from before stays too. It doesn't change any repository.",
    inputSchema: {
      type: 'object',
      properties: {
        title: text('A few words that say what the change does for the people who use it. For example: Let customers order the same things again.'),
        why: text('Why somebody wants it, in one or two sentences.'),
        repositories: {
          type: 'array',
          description: 'The repositories that the change touches.',
          items: {
            type: 'object',
            properties: {
              name: text("The name of the repository. That's its folder, or its name in Orca when it's somewhere else."),
              what: text('What this repository adds to the change, in one sentence. Leave it empty to take the repository out again, when nothing has to change there after all.'),
              branch: text("The branch with the work. Leave it out, unless that's in another folder than the usual one, like a worktree that you made for it."),
              after: { type: 'array', items: { type: 'string' }, description: "The repositories that have to be merged before this one, because it doesn't work without them. Leave it out when the order doesn't matter." }
            },
            required: ['name', 'what'],
            additionalProperties: false
          }
        }
      },
      additionalProperties: false
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async run(said, session, { by, chat, remember }) {
      const { project } = await lookAgain(session, { withGitHub: false })
      const task = await readTask(project.here)
      const { id } = await describe(said, { folder: project.folder, projectId: project.id, others: session.otherProjects(), group: project.isGroup ? project.repos : null, task: task && `task:${task.id}`, place: task && project.here, by, chat, checkouts: checkoutsIn(session) })
      remember(id)
      return afterDescribing(await lookAgain(session), `described:${id}`)
    }
  },
  {
    name: 'related_pull_requests',
    title: 'Link the pull requests of a change',
    description: "Writes a short text for each pull request of the change that you described last, which tells its readers about the others and the order to merge them in. Add each text to the description of its pull request with your own tools. This doesn't write anything to GitHub.",
    inputSchema: {
      type: 'object',
      properties: { change: text('The title of the change. Leave it out for the one that you described last.') },
      additionalProperties: false
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
    async run({ change }, session, { chat, last }) {
      const found = await lookAgain(session)
      return relatedTexts(found, { change, chat, last, descriptions: session.descriptions })
    }
  }
]

/** Agents don't ask often, so each time everything is read again. */
async function lookAgain(session, { withGitHub = true } = {}) {
  // An agent can ask for several things at once. Then it doesn't know yet what the answer to the first one says.
  const { told } = session
  session.touchAll()
  // Somebody can have changed a group since the agent started, or put this repository in one.
  const { project } = await session.look({ isSure: true })
  if ((project.isGroup ? project.id : null) !== session.group) throw new Problem("This repository isn't in the same project anymore as when you started, so nothing here is about it. The person can change that in Orca's sidebar or in the Monorepofy panel. An agent that starts now knows how it is.")
  if (session.group) checkNames(session, project, told)
  if (withGitHub) await session.askGitHub({ isUrgent: true })
  return session.found
}

const foldersOf = ({ repos }) => new Map(repos.map(({ name, folder }) => [name, folder]))

/**
 * An agent only knows the repositories of a group by their names. When one of those is about another repository now, it
 * has to hear that first, and once is enough. Otherwise it would say about that one what it knows about the other.
 * @param {Map<string, string>} told The folder of each one, as the agent knew it when it asked.
 */
function checkNames(session, project, told) {
  const now = foldersOf(project)
  const others = [...now].filter(([name, folder]) => told.has(name) && !isSame(told.get(name), folder))
  session.told = new Map([...session.told, ...now])
  if (!others.length) return
  const all = others.map(([name, folder]) => `${name} is the one in ${folder}`)
  throw new Problem(`Somebody changed which repositories belong together, and ${others.length > 1 ? 'some names are' : 'a name is'} about another repository than before. Now ${someOf(all)}. What you know about the one from before isn't about it. Look at it, then call this again.`)
}

/**
 * What's checked out where the agent works, by the name of the repository. People also put worktrees next to
 * the repository, and then the work is in the one that's on a branch of its own.
 */
function checkoutsIn(session) {
  const checkouts = new Map()
  const { project } = session
  for (const { repo, looks } of session.seen.values()) {
    const all = looks.filter(({ look, place }) => {
      const shown = session.shown(place)
      return !look.isBare && (project.isGroup ? !shown.elsewhere : isAt({ folder: look.folder, place: shown }, project))
    }).map(({ look }) => ({ branch: look.branch, isLoose: !look.branch || isShared(look, look.branch), goesTo: nameThere(look, session.pieces), folder: look.folder }))
    const usual = project.isGroup ? all.find(({ folder }) => isSame(folder, repo.checkout)) : (all.find(({ isLoose }) => !isLoose) ?? all[0])
    if (usual) checkouts.set(repo.name, { ...usual, others: all.filter((item) => item !== usual) })
  }
  if (!project.isGroup) return checkouts
  const mine = checkouts.get(project.group.mine)
  // Without the same name, nobody can tell whether it's the agent's work or somebody else's.
  const isOnBranch = mine && !mine.isLoose
  for (const [name, checkout] of checkouts) if (checkout !== mine && !checkout.isLoose && !(isOnBranch && checkout.branch === mine.branch)) {
    const [here, wanted] = !isOnBranch ? [mine ? "isn't on a branch for this change" : "is one that Git can't read", 'a branch of your own'] : [`is on ${mine.branch}`, `the branch ${mine.branch}`]
    checkout.isUnclear = `${name} is on ${checkout.branch}, and this repository ${here}. If ${checkout.branch} has your work, say so with "branch". If it's somebody else's, leave it as it is, make a worktree of ${name} with ${wanted}, and describe the change again.`
  }
  return checkouts
}

/** The name that the branch in a checkout has on the remote, when that's another one and only for this work. */
function nameThere(look, pieces) {
  const { pull, pushed } = pieces.find(({ folder, branch }) => folder === look.folder && branch === look.branch) ?? {}
  const name = pull?.branch ?? pushed?.name ?? look.branch
  return name === look.branch || isShared(look, name) ? null : name
}
