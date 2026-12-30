// Pull requests, as GitHub's command line sees them. It only asks. Nothing here changes anything on GitHub.
import { tmpdir } from 'node:os'
import { run } from './run.mjs'

/** How many repositories go in one question. GitHub gives up on a question that takes it too long. */
const REPOS_AT_ONCE = 20
/** A branch name can have been used before, so there can be older pull requests too. */
const PULLS_PER_BRANCH = 3

const isGitHub = (host) => /^(www\.|ssh\.)?github\.com$/i.test(host)

/** The computer and the path that a remote's address names, or null when it isn't on another computer. */
function readAddress(url) {
  // As in git@github.com:example/api.git. One letter is a drive, and more after the colon is another kind of address.
  const [, name, way] = url.match(/^(?:[^@/\\:]+@)?([^@/\\:]{2,}):(?!:|\/\/)(.+)$/) ?? []
  if (name) return { host: name, path: way, isSsh: true }
  try {
    const { protocol, hostname, pathname } = new URL(url)
    return { host: hostname, path: pathname, isSsh: /\bssh\b/.test(protocol) }
  } catch {
    return null
  }
}

/** What the names in the person's SSH settings stand for, as far as somebody asked. */
const hosts = new Map()

/**
 * Finds out which of these addresses lead to GitHub under another name. People with two accounts have one in
 * their SSH settings, such as github-work. The name alone says nothing: anybody can call a computer that.
 */
export async function learnHosts(urls, ask = hostInSsh) {
  const names = urls.map(readAddress).filter((address) => address?.isSsh && !isGitHub(address.host) && !hosts.has(address.host)).map(({ host }) => host)
  await Promise.all([...new Set(names)].map(async (name) => hosts.set(name, await ask(name))))
}

/** The computer that SSH would connect to. This only reads its settings. */
export async function hostInSsh(name) {
  // It comes from a repository, and must not look like one of the options.
  if (!/^\w[\w.-]*$/.test(name)) return null
  const { stdout } = await run(process.env.GIT_SSH || 'ssh', ['-G', name], { cwd: tmpdir(), timeoutMs: 5_000 })
  return stdout.match(/^hostname (\S+)/m)?.[1] ?? null
}

/** The repository on GitHub that a remote's address names, or null when it's somewhere else. Comes after `learnHosts`. */
export function gitHubRepo(url) {
  const { host, path, isSsh } = readAddress(url) ?? {}
  if (!host || !(isGitHub(host) || (isSsh && isGitHub(hosts.get(host) ?? '')))) return null
  const [, owner, name] = path.match(/^\/?([^/]+)\/([^/]+?)(?:\.git)?\/?$/) ?? []
  return owner ? `${owner}/${name}` : null
}

/** GitHub leaves a gap in a list for everything that this account isn't allowed to see. */
const nodesOf = (list) => (list?.nodes ?? []).filter(Boolean)

const PULL = `fragment pull on PullRequest {
  number title url state isDraft mergeable mergeStateStatus reviewDecision viewerDidAuthor
  baseRefName baseRefOid baseRef { target { oid } } headRefName headRefOid headRepository { nameWithOwner }
  additions deletions changedFiles createdAt mergedAt closedAt updatedAt mergeCommit { oid }
  statusCheckRollup { state contexts(first: 60) { nodes {
    __typename
    ... on CheckRun { name conclusion }
    ... on StatusContext { context state }
  } } }
}`

/**
 * Asks about these branches, and which other pull requests the person has open.
 * @param {{ slug: string, branches: string[] }[]} wanted Repositories on GitHub, and the branches to look for.
 * @param {{ withOwn?: boolean }} [how] Without `withOwn`, it's only about the branches.
 * @returns {Promise<{ repos: Map<string, { name: string, visibility: string, mainBranch: string | null, pulls: object[] }>, missing: string[], problem: string | null }>}
 */
export async function askPulls(wanted, { withOwn = true } = {}) {
  const groups = []
  for (let i = 0; i < wanted.length; i += REPOS_AT_ONCE) groups.push(wanted.slice(i, i + REPOS_AT_ONCE))
  const answers = await Promise.all(groups.map((group, index) => ask(questionFor(group, withOwn && index === 0))))
  const found = { repos: new Map(), missing: [], problem: answers.find(({ problem }) => problem)?.problem ?? null }
  const own = nodesOf(answers[0]?.data?.viewer?.pullRequests)
  const rest = new Map()
  groups.forEach((group, index) => {
    const { data, problem } = answers[index]
    if (!data) return
    group.forEach(({ slug, branches }, r) => {
      const repo = data[`r${r}`]
      if (!repo) return found.missing.push(slug)
      const pulls = branches.flatMap((_, b) => nodesOf(repo[`b${b}`]))
      found.repos.set(slug, { name: repo.nameWithOwner, visibility: repo.visibility.toLowerCase(), mainBranch: repo.defaultBranchRef?.name ?? null, pulls: pulls.map((pull) => readPull(pull, problem)) })
      // Theirs without a branch here: from another computer, or the branch is gone.
      const others = own.filter((pull) => pull.repository.nameWithOwner === repo.nameWithOwner && !pulls.some(({ number }) => number === pull.number))
      if (others.length) rest.set(slug, others.map(({ number }) => number))
    })
  })
  if (rest.size) await addByNumber(found, rest)
  return found
}

function questionFor(group, withOwn) {
  const variables = {}
  const parts = group.map(({ slug, branches }, r) => {
    const [owner, name] = slug.split('/')
    Object.assign(variables, { [`o${r}`]: owner, [`n${r}`]: name })
    const pulls = branches.map((branch, b) => {
      variables[`r${r}b${b}`] = branch
      return `b${b}: pullRequests(headRefName: $r${r}b${b}, first: ${PULLS_PER_BRANCH}, orderBy: { field: CREATED_AT, direction: DESC }) { nodes { ...pull } }`
    })
    return `r${r}: repository(owner: $o${r}, name: $n${r}) { nameWithOwner visibility defaultBranchRef { name } ${pulls.join(' ')} }`
  })
  if (withOwn) parts.unshift('viewer { pullRequests(states: OPEN, first: 100, orderBy: { field: UPDATED_AT, direction: DESC }) { nodes { number repository { nameWithOwner } } } }')
  return write(parts, variables)
}

/** Names from a repository only ever travel as values, never inside the question. */
function write(parts, variables) {
  const body = parts.join('\n')
  const names = Object.keys(variables).map((name) => `$${name}: ${typeof variables[name] === 'number' ? 'Int' : 'String'}!`)
  return { query: `query(${names.join(', ')}) {\n${body}\n}${body.includes('...asked') ? `\n${ASKED}` : ''}${/\.\.\.(pull|asked)/.test(body) ? `\n${PULL}` : ''}`, variables }
}

async function addByNumber(found, rest) {
  const variables = {}
  const slugs = [...rest.keys()]
  const parts = slugs.map((slug, r) => {
    const [owner, name] = slug.split('/')
    Object.assign(variables, { [`o${r}`]: owner, [`n${r}`]: name })
    const pulls = rest.get(slug).map((number, p) => {
      variables[`r${r}p${p}`] = number
      return `p${p}: pullRequest(number: $r${r}p${p}) { ...pull }`
    })
    return `r${r}: repository(owner: $o${r}, name: $n${r}) { ${pulls.join(' ')} }`
  })
  const { data, problem } = await ask(write(parts, variables))
  found.problem ??= problem
  slugs.forEach((slug, r) => found.repos.get(slug).pulls.push(...Object.values(data?.[`r${r}`] ?? {}).filter(Boolean).map((pull) => readPull(pull, problem))))
}

/** The most commits that GitHub lists at once. */
const MOST_COMMITS = 100
/** GitHub needs some time to compare, so only this many go in one question. */
const LISTS_AT_ONCE = 25

/**
 * Asks which commits these pull requests add. For an open one that's everything that the other branch doesn't have, and
 * GitHub says which two commits it compared: somebody can push to one of them in the meantime.
 * @param {{ repo: string, number: number, state: string, head: string, baseHead: string }[]} pulls
 * @returns {Promise<(string[] | null)[]>} Their IDs, in the same order as `pulls`. Null when GitHub doesn't list all of
 *   them, or compared something else.
 */
export async function askCommits(pulls) {
  const groups = []
  for (let i = 0; i < pulls.length; i += LISTS_AT_ONCE) groups.push(pulls.slice(i, i + LISTS_AT_ONCE))
  return (await Promise.all(groups.map(async (group) => {
    const variables = {}
    const parts = group.map(({ repo, number, state, head }, p) => {
      const [owner, name] = repo.split('/')
      Object.assign(variables, { [`o${p}`]: owner, [`n${p}`]: name, [`p${p}`]: number })
      const isEnded = state !== 'open' && state !== 'draft'
      if (!isEnded) variables[`h${p}`] = head
      const list = isEnded
        ? `headRefOid commits(first: ${MOST_COMMITS}) { totalCount nodes { commit { oid } } }`
        : `baseRef { compare(headRef: $h${p}) { baseTarget { oid } headTarget { oid } commits(first: ${MOST_COMMITS}) { totalCount nodes { oid } } } }`
      return `a${p}: repository(owner: $o${p}, name: $n${p}) { pullRequest(number: $p${p}) { ${list} } }`
    })
    const { data } = await ask(write(parts, variables))
    return group.map((pull, p) => readCommits(data?.[`a${p}`]?.pullRequest, pull))
  }))).flat()
}

function readCommits(answer, { head, baseHead }) {
  const { baseTarget, headTarget, commits } = answer?.baseRef?.compare ?? { headTarget: { oid: answer?.headRefOid }, commits: answer?.commits }
  if (!commits || headTarget?.oid !== head || (baseTarget && baseTarget.oid !== baseHead)) return null
  const ids = nodesOf(commits).map((node) => node.oid ?? node.commit?.oid).filter(Boolean)
  return ids.length === commits.totalCount ? ids : null
}

/** The most pull requests of each kind in one answer. */
const MOST_ASKED = 50

const ASKED = `fragment asked on PullRequest {
  ...pull body author { login } repository { nameWithOwner } viewerLatestReview { state commit { oid } }
  timelineItems(itemTypes: [REVIEW_REQUESTED_EVENT, ASSIGNED_EVENT], last: 40) { nodes {
    ... on ReviewRequestedEvent { id createdAt actor { login } requestedReviewer { ... on User { login } } }
    ... on AssignedEvent { id createdAt actor { login } assignee { ... on User { login } } }
  } }
}`

/**
 * What can wait for somebody, the clearest first. GitHub takes a review request back once the review is there, so that's
 * the one that says "please look at this". An assignment only says whose job it is, and it stays.
 */
const WAITING = {
  asked: 'user-review-requested:@me',
  assigned: 'assignee:@me -author:@me -user-review-requested:@me',
  team: 'review-requested:@me -author:@me -user-review-requested:@me'
}

/**
 * Asks which open pull requests wait for the person who is signed in, in every repository that they can see.
 * @returns {Promise<{ login: string | null, pulls: object[] | null, more: number, problem: string | null }>} `pulls` is null
 *   without an answer. Each one has its `repo`, its `author`, its text as `body`, what `kind` it is, see `WAITING`, and
 *   who asked and when in `ask`. That has another ID when somebody asks again, and all that this person was asked so far
 *   in `ids`. `more` is how many didn't fit.
 */
export async function askRequests() {
  const parts = Object.entries(WAITING).map(([kind, who]) => `${kind}: search(type: ISSUE, first: ${MOST_ASKED}, query: "is:pr is:open draft:false archived:false ${who} sort:updated-desc") { issueCount nodes { ...asked } }`)
  const { data, problem } = await ask({ query: `query {\nviewer { login }\n${parts.join('\n')}\n}\n${ASKED}\n${PULL}`, variables: {} })
  const login = data?.viewer?.login ?? null
  // Without one of the lists, something can be missing that nobody would notice.
  if (!login || Object.keys(WAITING).some((kind) => !data[kind])) return { login, pulls: null, more: 0, problem: problem ?? "GitHub didn't say what waits for you." }
  const found = new Map()
  for (const kind of Object.keys(WAITING)) {
    for (const node of nodesOf(data[kind]).filter(({ number }) => number)) if (!found.has(node.url)) found.set(node.url, readRequest(node, kind, login, problem))
  }
  const more = Object.keys(WAITING).reduce((sum, kind) => sum + Math.max(0, data[kind].issueCount - MOST_ASKED), 0)
  // An assignment stays after the review. Until there's something new, nobody waits for that person.
  return { login, pulls: [...found.values()].filter(({ kind, isReviewed }) => kind !== 'assigned' || !isReviewed), more, problem }
}

function readRequest(node, kind, login, problem) {
  const isMe = (who) => who?.login?.toLowerCase() === login.toLowerCase()
  const events = nodesOf(node.timelineItems).filter(({ id }) => id)
  const event = events.findLast(({ requestedReviewer, assignee }) => (kind === 'asked' ? isMe(requestedReviewer) : kind === 'assigned' ? isMe(assignee) : requestedReviewer !== undefined && !requestedReviewer?.login))
  const id = event?.id ?? `${kind} ${node.url}`
  const mine = events.filter(({ requestedReviewer, assignee }) => isMe(requestedReviewer) || isMe(assignee))
  const { viewerLatestReview: review } = node
  return {
    ...readPull(node, problem),
    repo: node.repository.nameWithOwner,
    author: node.author?.login ?? 'ghost',
    body: node.body ?? '',
    kind,
    ask: { id, ids: [...new Set([id, ...mine.map((item) => item.id)])], at: Date.parse(event?.createdAt ?? node.createdAt), by: event?.actor?.login ?? node.author?.login ?? 'ghost', isOwn: isMe(event?.actor) },
    isReviewed: Boolean(review) && review.state !== 'PENDING' && review.commit?.oid === node.headRefOid
  }
}

const NOT_SIGNED_IN = /gh auth login|authentication|HTTP 401|Bad credentials/i

/** One question. GitHub can answer a part of it, and then gh says that it failed. */
async function ask(question) {
  // Some companies have a GitHub of their own, and then gh can be set up to ask that one.
  const { error, stdout, stderr } = await run(process.env.GH_PATH || 'gh', ['api', 'graphql', '--hostname', 'github.com', '--input', '-'], { cwd: tmpdir(), input: JSON.stringify(question), timeoutMs: 25_000 })
  const answer = parse(stdout)
  if (answer?.data) {
    const other = answer.errors?.find(({ type }) => type !== 'NOT_FOUND')
    return { data: answer.data, problem: other ? `GitHub couldn't answer everything: ${firstLine(other.message)}` : null }
  }
  if (error?.code === 'ENOENT') return { data: null, problem: "GitHub's command line isn't installed. Get gh from cli.github.com, then run gh auth login." }
  if (NOT_SIGNED_IN.test(stderr)) return { data: null, problem: "GitHub's command line isn't signed in. Run gh auth login in a terminal." }
  if (error?.killed) return { data: null, problem: "GitHub didn't answer in time." }
  return { data: null, problem: `Couldn't reach GitHub. ${firstLine(answer?.errors?.[0]?.message || stderr || error?.message || '')}`.trim() }
}

const firstLine = (text) => text.trim().split('\n')[0].slice(0, 300)

function parse(text) {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

const FAILED = ['FAILURE', 'ERROR', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STARTUP_FAILURE']

/** GitHub needs a moment to start the checks of a new commit. Until then, it says that there are none. */
const CHECKS_START_WITHIN_MS = 2 * 60_000

/** Only what a check says for sure. No checks, or an answer nobody knows, is never the same as passed. */
function readChecks({ statusCheckRollup: rollup, state: pullState, updatedAt }, problem) {
  // Some sign-ins can see a pull request but not its checks.
  if (!rollup && problem) return { state: 'unknown', failed: [] }
  if (!rollup) return { state: pullState === 'OPEN' && Date.now() - Date.parse(updatedAt) < CHECKS_START_WITHIN_MS ? 'waiting' : 'none', failed: [] }
  const state = { SUCCESS: 'passed', FAILURE: 'failed', ERROR: 'failed', PENDING: 'running', EXPECTED: 'running' }[rollup.state] ?? 'unknown'
  // There are two kinds, and each one has other words for its name and its result.
  return { state, failed: nodesOf(rollup.contexts).filter((node) => FAILED.includes(node.conclusion ?? node.state)).map((node) => ({ name: node.name ?? node.context })) }
}

/** `problem` is what GitHub couldn't answer. Something that's missing can be missing because of that. */
function readPull(pull, problem) {
  return {
    number: pull.number,
    title: pull.title,
    url: pull.url,
    state: pull.state === 'OPEN' ? (pull.isDraft ? 'draft' : 'open') : pull.state.toLowerCase(),
    checks: readChecks(pull, problem),
    review: { APPROVED: 'approved', CHANGES_REQUESTED: 'changes', REVIEW_REQUIRED: 'required' }[pull.reviewDecision] ?? 'none',
    hasConflicts: pull.mergeable === 'CONFLICTING' || pull.mergeStateStatus === 'DIRTY',
    // GitHub's own word on it: what its merge button would do now.
    canMerge: { CLEAN: 'yes', HAS_HOOKS: 'yes', UNSTABLE: 'yes', BLOCKED: 'no', DIRTY: 'no', BEHIND: 'behind' }[pull.mergeStateStatus] ?? 'unknown',
    into: pull.baseRefName,
    // Where that branch is now. For one that ended, what counts is where it was then.
    baseHead: (pull.state === 'OPEN' && pull.baseRef?.target?.oid) || pull.baseRefOid,
    branch: pull.headRefName,
    head: pull.headRefOid,
    from: pull.headRepository?.nameWithOwner ?? null,
    isOwn: pull.viewerDidAuthor,
    added: pull.additions,
    removed: pull.deletions,
    files: pull.changedFiles,
    createdAt: Date.parse(pull.createdAt),
    endedAt: Date.parse(pull.mergedAt ?? pull.closedAt ?? '') || null,
    /** The newest commit that the merge made in the other branch. */
    mergedAs: pull.mergeCommit?.oid ?? null,
    updatedAt: Date.parse(pull.updatedAt)
  }
}
