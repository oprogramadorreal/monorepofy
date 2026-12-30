// Keeps an eye on what waits for the person's review, also while nobody looks at the panel, and says so once. What it said
// already and which reviews somebody started are in ~/.monorepofy, because Orca can start the plugin again at any time.
import { join } from 'node:path'
import { askRequests } from './github.mjs'
import { homeFolder, readIfThere, replaceFile } from './home.mjs'
import { changesIn, isForMe, newsAbout } from './requests.mjs'

const file = () => join(homeFolder(), 'reviews.json')

/** How often to ask GitHub. It's one question for all repositories, and costs a few of the 5,000 points in an hour. */
const ASK_AGAIN_MS = 2 * 60_000
/** When GitHub doesn't answer, it's asked less and less often, up to this. */
const LONGEST_WAIT_MS = 30 * 60_000
/** What the panel shows is never older than this while somebody looks at it. */
const FRESH_MS = 60_000
/** People open the pull requests of one change one after the other. This waits until no more come, so it's news once. */
const SETTLED_MS = 60_000
/** But somebody who never stops doesn't keep it quiet forever. */
const LONGEST_SILENCE_MS = 5 * 60_000
/** Older ones go when there are more than this. */
const MOST_KEPT = 2_000

export class Inbox {
  /**
   * @param {{ tell: (news: { title: string, body: string }) => Promise<unknown>, changed: () => void, ask?: typeof askRequests, now?: () => number }} how
   *   `tell` shows a notification, and `changed` hears when there's something else to see.
   */
  constructor({ tell, changed, ask = askRequests, now = Date.now }) {
    Object.assign(this, { tell, changed, ask, now })
    this.login = null
    /** Null until GitHub answered. An empty list means that nothing waits. */
    this.pulls = null
    this.more = 0
    this.at = null
    this.problem = null
    this.askedAt = 0
    this.failures = 0
    /** When this first saw each question from somebody, by its ID. The clock on GitHub can be another one. */
    this.firstSeen = new Map()
    /** What's in the file, by account. Only one process writes it, so reading it once is enough. */
    this.saved = null
    this.asking = null
    this.timer = null
    this.isStopped = false
  }

  start() {
    void this.look()
  }

  stop() {
    this.isStopped = true
    clearTimeout(this.timer)
  }

  /** Every change that waits, the newest first. */
  changes = () => changesIn(this.pulls ?? [])

  /** Asks again when it's time for that. Everybody who wants to know in the meantime gets the same answer. */
  look({ isUrgent = false } = {}) {
    if (!isUrgent && !this.asking && this.askedAt && this.now() - this.askedAt < FRESH_MS) return Promise.resolve()
    return (this.asking ??= this.lookNow().finally(() => (this.asking = null)))
  }

  /** The same, but the answer is about what's there from now on. */
  async lookAgain() {
    await this.asking
    return this.look({ isUrgent: true })
  }

  async lookNow() {
    clearTimeout(this.timer)
    this.askedAt = this.now()
    const before = this.mark()
    const { login, pulls, more, problem } = await this.ask().catch(({ message }) => ({ login: null, pulls: null, more: 0, problem: `Couldn't read what GitHub answered. ${message}` }))
    this.problem = problem
    if (pulls) {
      this.failures = 0
      // Somebody can sign in with another account, and nothing of the last one counts then.
      Object.assign(this, { login, pulls, more, at: this.now() })
      const known = new Set(pulls.map(({ ask }) => ask.id))
      for (const id of this.firstSeen.keys()) if (!known.has(id)) this.firstSeen.delete(id)
      for (const id of known) if (!this.firstSeen.has(id)) this.firstSeen.set(id, this.now())
    } else this.failures++
    const waitMs = pulls ? await this.tellNews() : null
    if (before !== this.mark()) this.changed()
    if (this.isStopped) return
    const nextMs = pulls ? Math.min(ASK_AGAIN_MS, waitMs ?? Infinity) : Math.min(LONGEST_WAIT_MS, ASK_AGAIN_MS * 2 ** (this.failures - 1))
    this.timer = setTimeout(() => void this.look({ isUrgent: true }), nextMs)
    this.timer.unref?.()
  }

  mark = () => JSON.stringify([this.login, this.pulls, this.more, this.problem])

  /**
   * Says what's new. With several at once, that's one notification.
   * @returns {Promise<number | null>} How long until something can be told that somebody may still be adding to.
   */
  async tellNews() {
    const saved = this.of(this.login)
    const isNew = ({ kind, ask }) => isForMe({ kind }) && !ask.isOwn && !saved.told.has(ask.id)
    const news = this.changes().map((change) => ({ change, seen: change.pulls.filter(isNew).map(({ ask }) => this.firstSeen.get(ask.id)) })).filter(({ seen }) => seen.length)
    const waitOf = ({ seen }) => Math.min(Math.max(...seen) + SETTLED_MS, Math.min(...seen) + LONGEST_SILENCE_MS) - this.now()
    const ready = news.filter((item) => waitOf(item) <= 0).map(({ change }) => change)
    if (ready.length) {
      try {
        await this.tell(newsAbout(ready))
        await this.heard(ready.flatMap(({ pulls }) => pulls))
      } catch {
        // Orca didn't take it. The next look tries again.
      }
    }
    const waits = news.map(waitOf).filter((ms) => ms > 0)
    return waits.length ? Math.max(1_000, Math.min(...waits)) : null
  }

  /** Somebody knows about these. That goes for everything they were asked so far: an assignment stays when a request is gone. */
  async heard(pulls) {
    if (!pulls.length) return
    const { told } = this.of(this.login)
    for (const { ask } of pulls) for (const id of ask.ids) told.set(id, this.now())
    await this.save()
  }

  /** The last review that somebody started here, by pull request: with which agent, when, and which commit that was. */
  started = () => (this.login ? this.of(this.login).started : new Map())

  /** Somebody can sign in with another account while an agent opens, so `login` is who started it. */
  async remember(login, pulls, agent) {
    const { started } = this.of(login)
    for (const { key, head } of pulls) {
      started.delete(key)
      started.set(key, { head, agent, at: this.now() })
    }
    await this.save()
  }

  of(login) {
    this.saved ??= load()
    if (!this.saved.has(login)) this.saved.set(login, { told: new Map(), started: new Map() })
    return this.saved.get(login)
  }

  save() {
    const newest = (all) => [...all].slice(-MOST_KEPT)
    const accounts = [...this.saved].map(([login, { told, started }]) => [login, { told: newest(told), started: newest(started) }])
    return replaceFile(file(), JSON.stringify({ version: 1, accounts: Object.fromEntries(accounts) }))
  }
}

/** Anybody can have changed the file, so nothing in it is taken for granted. */
function load() {
  const pairs = (value) => (Array.isArray(value) ? value.filter((item) => Array.isArray(item) && typeof item[0] === 'string') : [])
  try {
    const { accounts } = JSON.parse(readIfThere(file()))
    return new Map(Object.entries(accounts).map(([login, all]) => [login, { told: new Map(pairs(all?.told)), started: new Map(pairs(all?.started).filter(([, item]) => typeof item?.head === 'string' && typeof item.agent === 'string')) }]))
  } catch {
    return new Map()
  }
}
