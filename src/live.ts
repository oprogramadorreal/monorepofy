// What the panel knows, how it keeps up with the worker, and what its buttons ask for. What it looks like is in
// panel.tsx and repositories.tsx.
import { atom, on, plugin, read, set, type PanelContext } from 'orca'
import type { Branch, Card, Detail, Job, Question, View, Wish, Workspace } from './protocol'

/** Undefined until the first look. */
export const workspace = atom<Workspace | null | undefined>(undefined)
export const view = atom<View | null>(null)
export const tab = atom<string>('tab', 'changes', { persist: 'workspace' })
/** The change that's open. Its parts are how to find it again when an agent gives it another name. */
export const open = atom<{ id: string; parts: string[] } | null>('open', null, { persist: 'workspace' })
/** The repositories whose files are showing. */
export const unfolded = atom<string[]>([])
/** The repository that's open in the second tab, its branches, and what somebody looks for in them. */
export const openRepo = atom<string | null>('repo', null, { persist: 'workspace' })
export const branches = atom<{ branches: Branch[]; more: number } | null>(null)
export const search = atom('')
/** What somebody started in this workspace, and what the worker wants to know before that. */
export const job = atom<Job | null>(null)
export const question = atom<Question | null>(null)
export const problem = atom('')
export const isRefreshing = atom(false)
/** Somebody pressed a button that changes something, and there's no answer yet. */
const isAsking = atom(false)
/** This still shows the last workspace, and somebody is in another one already. */
const isElsewhere = atom(false)

/** Whether the buttons that change something have to wait. */
export const isOff = () => read(isAsking) || read(isElsewhere) || Boolean(read(job)?.isRunning)

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

// ---- Keeping up ----------------------------------------------------------------------------------

/** The workspace in front. Orca doesn't tell a panel the ID of a plain folder, because there's a path in it. */
let front: string | undefined
/** How often somebody went to another workspace. */
let moves = 0
let looking: Promise<void> | undefined
let lookAgain = false
let isUrgent = false
let timer: ReturnType<typeof setTimeout> | undefined
let isVisible = () => true

/** What the panel is showing. An answer that comes after this changed is about something else. */
const subject = () => JSON.stringify([moves, read(open)?.id])

/** Asks the worker how things are. Calls that come in the meantime become one more look at the end. */
function look() {
  lookAgain = true
  return (looking ??= lookUntilDone())
}

async function lookUntilDone() {
  let againInMs = 30_000
  while (lookAgain) {
    lookAgain = false
    const wanted = read(open)
    const asked = subject()
    const isRefresh = isUrgent
    isUrgent = false
    try {
      // Orca refuses a request with something undefined in it. Without an ID, the worker finds it itself.
      const seen = await plugin.request('look', { ...(front && { workspaceId: front }), ...(wanted && { open: wanted }), ...(isRefresh && { isRefresh }) }, { timeoutMs: 110_000 })
      if (asked !== subject()) {
        lookAgain = true
        continue
      }
      againInMs = seen.againInMs
      set(workspace, seen.workspace)
      set(view, seen.view)
      set(job, seen.job)
      set(isElsewhere, false)
      set(problem, '')
      const detail = seen.view?.detail
      // It's gone, or it has another name now.
      if (wanted && seen.view && !detail) set(open, null)
      else if (detail && (detail.id !== wanted?.id || detail.parts.length !== wanted.parts.length)) set(open, { id: detail.id, parts: detail.parts.map(({ id }) => id) })
      void lookAtBranches()
    } catch (error) {
      set(problem, message(error))
    }
  }
  looking = undefined
  set(isRefreshing, false)
  clearTimeout(timer)
  timer = setTimeout(() => isVisible() && void look(), againInMs)
}

async function lookAtBranches() {
  const [repo, where] = [read(openRepo), read(workspace)]
  if (!repo || !where) return
  const isStill = () => read(openRepo) === repo && read(workspace)?.id === where.id
  try {
    const found = await plugin.request('branches', { workspaceId: where.id, repo }, { timeoutMs: 110_000 })
    if (isStill()) set(branches, found)
  } catch (error) {
    if (isStill()) set(problem, message(error))
  }
}

export function setup({ subscriptions, visible }: PanelContext) {
  let place = ''
  let terminals: string[] = []
  isVisible = () => read(visible)
  subscriptions.push(
    // Also comes once right away, and whenever a tab opens or closes.
    on('workspace.changed', ({ context }) => {
      front = context?.workspaceId
      const here = JSON.stringify([front, context?.displayName, context?.branch])
      // Without an ID, another folder can look just the same. But two folders never have a terminal in common.
      const before = terminals
      terminals = context?.terminals.map(({ id }) => id) ?? []
      const isSame = here === place && (!context || front || terminals.some((id) => before.includes(id)))
      if (!isSame) {
        place = here
        moves++
        set(isElsewhere, true)
        set(unfolded, [])
        set(branches, null)
        set(search, '')
        set(question, null)
        set(job, null)
        // Until the answer is here, an old one is better than nothing. But not in a place without any.
        if (!context) {
          set(workspace, null)
          set(view, null)
        }
      }
      if (context) void look()
    }),
    plugin.on('changed', () => isVisible() && void look()),
    plugin.on('progress', ({ workspaceId, job: now }) => {
      if (read(isElsewhere) || workspaceId !== read(workspace)?.id) return
      // What became of it has buttons that do something with the rows below. So it only comes together with them, from the
      // next look: the workspace can have got another folder in the meantime.
      if (now.isRunning) set(job, now)
      else void look()
    }),
    // What happened while nobody could see it.
    { dispose: watchVisible(visible) }
  )
  return () => clearTimeout(timer)
}

/** Atoms only tell the drawing about a change, so this looks at it once in a while. */
function watchVisible(visible: PanelContext['visible']) {
  let was = read(visible)
  const interval = setInterval(() => {
    const is = read(visible)
    if (is && !was) void look()
    was = is
  }, 1000)
  return () => clearInterval(interval)
}

// ---- What the buttons do -------------------------------------------------------------------------

const here = () => (front ? { workspaceId: front } : {})

export function show(change: { id: string } | null) {
  set(open, change && { id: change.id, parts: [] })
  set(unfolded, [])
  void look()
}

export function showRepo(repo: string | null) {
  set(openRepo, repo)
  set(branches, null)
  set(search, '')
  set(question, null)
  void lookAtBranches()
}

async function attempt(work: () => Promise<unknown>) {
  try {
    await work()
    set(problem, '')
  } catch (error) {
    set(problem, message(error))
  }
}

export const review = ({ id, parts }: Detail, more: { part?: string; path?: string } = {}) =>
  attempt(() => plugin.request('openReview', { ...here(), id, parts: parts.map((part) => part.id), ...more }))

export const goTo = (root: string) => attempt(() => plugin.request('openWorkspace', { root }))
export const openSourceControl = ({ place }: Card) => attempt(() => plugin.request('openSourceControl', { ...here(), ...(place && { root: place.root }) }))

export function refresh() {
  isUrgent = true
  set(isRefreshing, true)
  void look()
}

/** Fetches, pulls, or goes to another branch, in the workspace that the panel shows. */
export async function act(wish: Wish) {
  const where = read(workspace)
  if (!where || isOff()) return
  set(question, null)
  set(isAsking, true)
  await attempt(async () => {
    const answer = await plugin.request('act', { workspaceId: where.id, ...wish }, { timeoutMs: 110_000 })
    if (read(isElsewhere) || read(workspace)?.id !== where.id) return
    set(question, answer.question)
    // The first news about it can be here before this answer.
    if (answer.job && answer.job.at !== read(job)?.at) set(job, answer.job)
  })
  set(isAsking, false)
}

const inThisOne = (name: 'stop' | 'forget') => attempt(async () => {
  const where = read(workspace)
  if (where) await plugin.request(name, { workspaceId: where.id })
})

export function stop() {
  const now = read(job)
  if (now) set(job, { ...now, isStopping: true })
  void inThisOne('stop')
}

/** Has an agent sum up what the pull brought that the panel shows. What goes wrong with that stays next to its button. */
export async function summarize() {
  const [where, now] = [read(workspace), read(job)]
  if (!where || !now?.summary || now.summary.state === 'opening' || isOff()) return
  const say = (next: Job) => read(job)?.at === now.at && set(job, next)
  say({ ...now, summary: { state: 'opening', problem: '' } })
  try {
    say(await plugin.request('summarize', { workspaceId: where.id, at: now.at }, { timeoutMs: 110_000 }))
  } catch (error) {
    say({ ...now, summary: { ...now.summary, problem: message(error) } })
  }
}

/** Somebody read what became of it. */
export function forget() {
  set(job, null)
  void inThisOne('forget')
}
