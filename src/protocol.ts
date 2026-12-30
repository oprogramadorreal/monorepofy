// What the panel and the review page can ask worker.mjs, and what they hear back.
export type Tone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger'
export type Line = { tone: Tone; title: string; text: string }
/**
 * What to do next, and where: in Orca's Source Control, or in these pull requests. In a group, every repository has a
 * Source Control of its own, and `places` are the ones to go to.
 */
export type Next = Line & { inSourceControl: boolean; places: { repo: string; root: string }[]; links: { label: string; url: string }[] }
export type Note = { tone: Tone; text: string }

/** `viewed` is how many files somebody has looked at, and `changedAgain` how many of those changed since. */
export type Size = { files: number; added: number; removed: number; viewed: number; changedAgain: number }
export type Pull = { number: number; url: string; title: string; label: string; tone: Tone }
/** Its status is the letter that Git has for it, or undone when it's back to how it was and only the next commit would still change it. */
export type File = { path: string; status: string; added: number; removed: number; seen: 'new' | 'viewed' | 'changed' }
/** Some files of a repository. `more` is how many don't fit in the list, and a problem is why nobody knows them. */
export type Files = { size: Size; files: File[]; more: number; problem: string }
/** The ways to look at a change in the review: everything, or only what's committed, what isn't, or what's on GitHub. */
export type Way = 'all' | 'committed' | 'loose' | 'pull'

/** One change, in a few lines. */
export type Card = {
  id: string
  title: string
  /** Null when they aren't all the same. */
  branch: string | null
  authors: string[]
  repos: string[]
  /** All of them as one text, with the order to merge them if there is one. */
  way: string
  hasOrder: boolean
  size: Size
  /** How many files aren't in a commit yet. */
  uncommitted: number
  pulls: { all: number; merged: number }
  next: Next
  approval: Line | null
  place: { root: string; name: string } | null
  /** The words for a place that this project has nothing to do with. */
  elsewhere: string | null
  isHere: boolean
  isFinished: boolean
  changedAt: number | null
}

/** One repository in a change. */
export type Part = {
  id: string
  repo: string
  about: string | null
  step: number | null
  purpose: string
  branch: string | null
  where: string
  /** Its own workspace, in a group where somebody has another one open. */
  root: string | null
  size: Size
  commits: number
  pull: Pull | null
  notes: Note[]
  /**
   * What isn't committed, against the last commit, and what is. A file that somebody committed and changed again is in both.
   * With too many repositories for the panel, nobody has these.
   */
  loose?: Files
  committed?: Files
}

export type Detail = Card & { why: string; reason: string; untouched: string[]; parts: Part[] }

/** A repository, and the branch that's checked out in this workspace. In a group, each one is in a workspace of its own. */
export type Repo = {
  repo: string
  /** Null when no branch is checked out. Then there can still be a commit. */
  branch: string | null
  commit: string | null
  /** Another one as soon as a button would mean something else. */
  mark: string
  /** Where it's checked out. */
  folder: string
  /** Where it belongs: its main branch, or the one of the task in a task folder. Null when nobody knows. */
  home: string | null
  isHome: boolean
  /** The branch that it pulls from. */
  follows: string | null
  notes: Note[]
  pull: Pull | null
  /** The change that this branch is in. Without a title, it's work that isn't on a branch of its own. */
  work: { id: string; title: string | null } | null
  fetchedAt: number | null
  /** Why a button can't do anything, or nothing when it can. */
  whyNoPull: string
  whyNoFetch: string
  /** In a group: whether it's the one that's open, the worktree that it's in when that isn't its original folder, and its workspace. */
  isMine: boolean
  where: string
  root: string | null
}

export type Repositories = {
  rows: Repo[]
  /** Null when it isn't the same for all of them. */
  home: string | null
  isTask: boolean
  /** In a group, the branch of the one that's open, when that's only for some work. The others can be on the same one. */
  ownBranch: string | null
  /** How many have a remote that nobody asked yet. */
  unfetched: number
  /** The oldest of all. Null when nobody asked for some of them yet. */
  fetchedAt: number | null
  /** The ones of the project that aren't in this workspace. */
  away: string[]
}

export type Branch = {
  name: string
  /** Null when it's here. Otherwise only that remote has it, as far as this computer knows. */
  remote: string | null
  at: number | null
  isCurrent: boolean
  /** The other place where it's checked out. Git doesn't let two have the same one. */
  where: string | null
}

export type Action = 'fetch' | 'pull' | 'switch'
/** What somebody pressed. With `isOne`, it's only about this repository. `sure` is what they said yes to already. */
export type Wish = { action: Action; isOne: boolean; sure: string[]; repos: { repo: string; folder: string; mark: string; to?: string; remote?: string | null }[] }
/** What to ask before something happens. Without `ask`, the answer is no, and this says why. */
export type Question = Line & {
  moves: { repo: string; text: string }[]
  stays: { repos: string[]; text: string }[]
  confirm: string | null
  /** What to send after a yes. */
  ask: Wish | null
}
/** Whether an agent sums up what a pull brought, and why that didn't work, or what to look at. */
export type Summary = { state: 'none' | 'opening' | 'open'; problem: string }
/** What somebody started, and what became of it. */
export type Job = Line & {
  kind: Action
  at: number
  /** The repository, when it's about a single one. */
  only: string | null
  isRunning: boolean
  isStopping: boolean
  done: number
  total: number
  /** What somebody has to look at. */
  open: { repos: string[]; tone: Tone; text: string }[]
  fine: { repo: string; text: string }[]
  /** The ones that can work another time. */
  failed: { repo: string; folder: string | null; branch: string | null }[]
  /** Null when there's nothing to sum up. */
  summary: Summary | null
}

/**
 * The group in Orca's sidebar that this repository is in, when it's a project of its own there. With `isAsked`, nobody
 * knows yet whether they belong together.
 */
export type Group = { id: string; mark: string; mine: string; names: string[]; isTogether: boolean; isAsked: boolean; why: string }

export type View = {
  project: { name: string; repos: number; isTask: boolean; isMultiRepo: boolean }
  group: Group | null
  changes: Card[]
  finished: Card[]
  /** Work that isn't on a branch of its own. */
  loose: { id: string; repo: string; text: string; size: Size }[]
  /** Tasks of Adversarial Collab without any work to see yet. */
  waiting: { id: string; title: string; text: string; at: number }[]
  quiet: string[]
  older: { repo: string; branch: string; at: number }[]
  leftOut: string[]
  problems: string[]
  github: { at: number | null; problem: string | null; missing: string[]; isUsed: boolean }
  detail: Detail | null
  repositories: Repositories
  at: number
}

/** An agent on this computer, and the one that somebody chose for reviews. Null means as always. */
export type Agent = { id: string; name: string; isDefault: boolean }
export type Named = { id: string; name: string }
/** How hard an agent can think, with the model that it's set to. */
export type Efforts = { model: Named | null; efforts: Named[] }

/** A pull request that waits for the person's review. */
export type Waiting = {
  key: string
  repo: string
  number: number
  url: string
  title: string
  step: number | null
  size: string
  /** Whether an agent here can read it. */
  isReadable: boolean
  notes: Note[]
}
/** The pull requests that belong to one change, and what became of the last review that somebody started here. */
export type Request = {
  id: string
  title: string
  who: string
  at: number
  reason: string
  also: string
  /** Where an agent starts. Null when Orca has none of these repositories. */
  place: { id: string; name: string; isHere: boolean; isGroup: boolean } | null
  pulls: Waiting[]
  /** `doing` is what takes a while when one starts. */
  review: { state: 'none' | 'starting' | 'open'; doing: string; agent: string; at: number | null; news: string; problem: string }
}
export type Reviews = {
  /** Who is signed in on GitHub. */
  login: string | null
  at: number | null
  problem: string | null
  /** Without that, nobody knows whether something waits. */
  isKnown: boolean
  /** How many changes wait for this person, and not for a whole team. */
  count: number
  /** How many pull requests didn't fit in the answer. */
  more: number
  changes: Request[]
}

export type Workspace = { id: string; name: string; isOnThisComputer: boolean }

declare module 'orca' {
  interface PluginRequests {
    /** Without an ID, it's the workspace in front. `open` is the change that the panel shows all of. */
    look: { input: { workspaceId?: string; open?: { id: string; parts: string[] }; isRefresh?: boolean }; output: { workspace: Workspace | null; view: View | null; job: Job | null; againInMs: number; reviews: Reviews; isForReviews: boolean } }
    /** Shows a change in a tab, from the start or at one of its repositories or files. `view` is the way to look at it. */
    openReview: { input: { workspaceId?: string; id: string; parts: string[]; view?: Way; part?: string; path?: string }; output: null }
    openWorkspace: { input: { root: string }; output: null }
    openSourceControl: { input: { workspaceId?: string; root?: string }; output: null }
    /** Fetches, pulls, or goes to another branch. The ID is the one of the workspace that the panel shows. */
    act: { input: Wish & { workspaceId: string }; output: { job: Job | null; question: Question | null } }
    /** Whether the repositories of a group belong together. */
    group: { input: { workspaceId: string; id: string; mark: string; isTogether: boolean }; output: null }
    /** Leaves the ones alone that it didn't start yet. */
    stop: { input: { workspaceId: string }; output: null }
    /** Somebody read what became of it. */
    forget: { input: { workspaceId: string }; output: null }
    /** Opens the default agent in a tab, to sum up what a pull brought. `at` says which one. */
    summarize: { input: { workspaceId: string; at: number }; output: Job }
    agents: { input: null; output: Agent[] }
    efforts: { input: { agent: string }; output: Efforts }
    /**
     * Has an agent review these pull requests of a change, in the place that the card names. `shown` is everything that the card
     * had, also what somebody left out. Without an effort, it thinks as hard as always.
     */
    startReview: { input: { workspaceId?: string; keys: string[]; shown: string[]; place: string; agent: string; effort: string | null }; output: Reviews }
    branches: { input: { workspaceId: string; repo: string }; output: { branches: Branch[]; more: number } }
  }
  interface PluginPanelEvents {
    /** Something is different now. Ask again. */
    changed: null
    /** How far something is that somebody started in this workspace, or in any one of this group. */
    progress: { workspaceId: string; group: string | null; job: Job }
  }
}
