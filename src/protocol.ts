// What the panel and the review page can ask worker.mjs, and what they hear back.
export type Tone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger'
export type Line = { tone: Tone; title: string; text: string }
/** What to do next, and where: in Orca's Source Control, or in these pull requests. */
export type Next = Line & { inSourceControl: boolean; links: { label: string; url: string }[] }
export type Note = { tone: Tone; text: string }

/** `viewed` is how many files somebody has looked at, and `changedAgain` how many of those changed since. */
export type Size = { files: number; added: number; removed: number; viewed: number; changedAgain: number }
export type Pull = { number: number; url: string; title: string; label: string; tone: Tone }
export type File = { path: string; status: string; added: number; removed: number; seen: 'new' | 'viewed' | 'changed'; isLoose: boolean }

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
  size: Size
  commits: number
  pull: Pull | null
  notes: Note[]
  files: File[]
  moreFiles: number
}

export type Detail = Card & { why: string; reason: string; untouched: string[]; parts: Part[] }

export type View = {
  project: { name: string; repos: number; isTask: boolean; isMultiRepo: boolean }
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
  at: number
}

export type Workspace = { id: string; name: string; isOnThisComputer: boolean }

declare module 'orca' {
  interface PluginRequests {
    /** Without an ID, it's the workspace in front. `open` is the change that the panel shows all of. */
    look: { input: { workspaceId?: string; open?: { id: string; parts: string[] }; isRefresh?: boolean }; output: { workspace: Workspace | null; view: View | null; againInMs: number } }
    /** Shows a change in a tab, from the start or at one of its repositories or files. */
    openReview: { input: { workspaceId?: string; id: string; parts: string[]; part?: string; path?: string }; output: null }
    openWorkspace: { input: { root: string }; output: null }
    openSourceControl: { input: { workspaceId?: string; root?: string }; output: null }
  }
  interface PluginPanelEvents {
    /** Something is different now. Ask again. */
    changed: null
  }
}
