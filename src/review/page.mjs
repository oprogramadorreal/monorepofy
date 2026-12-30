// The review page: every file of one change, from all of its repositories, in one place. It asks the
// worker for everything, and a patch only when it's about to come into view.
import { pairsIn, readPatch } from './diff.mjs'
import { highlight, languageOf, mix } from './highlight.mjs'

const { orca } = window
const find = (id) => document.getElementById(id)

/** Makes an element. What comes from a repository only ever gets in as text, so none of it can become a part of the page. */
function el(tag, { on = {}, data = {}, ...props } = {}, ...children) {
  const element = Object.assign(document.createElement(tag), props)
  for (const [name, handler] of Object.entries(on)) element.addEventListener(name, handler)
  for (const [name, value] of Object.entries(data)) element.setAttribute(name, value)
  element.append(...children.flat().filter((child) => child || child === 0).map((child) => (child instanceof Node ? child : String(child))))
  return element
}

const number = (value) => value.toLocaleString('en-US')
const plural = (count, one, many = `${one}s`) => `${number(count)} ${count === 1 ? one : many}`

/** Says it in words instead of a date: "3 hours ago". */
const relative = new Intl.RelativeTimeFormat('en', { numeric: 'auto' })
function ago(at) {
  const minutes = Math.round((at - Date.now()) / 60_000)
  if (minutes > -60) return relative.format(minutes, 'minute')
  return minutes > -24 * 60 ? relative.format(Math.round(minutes / 60), 'hour') : relative.format(Math.round(minutes / 60 / 24), 'day')
}

// ---- What's known --------------------------------------------------------------------------------

/** The text of the tab's file. It says which change this is, and the worker reads it. */
let text = ''
let outline = null
let view = 'all'
/** How somebody wants to look at it who pressed something in the panel. After that, it's up to whoever is on the page. */
function viewIn(words) {
  try {
    return JSON.parse(words).view ?? view
  } catch {
    return view
  }
}
/** The last press in the panel that this page has followed. */
let followed = 0
const files = new Map()

/** Somebody's habits, kept for the next review. */
const habits = {
  get: (name) => { try { return localStorage.getItem(name) } catch { return null } },
  set: (name, value) => { try { localStorage.setItem(name, value) } catch { /* Then it's only for now. */ } }
}
let isSplit = habits.get('layout') === 'split'

const ask = (name, more = {}) => orca.plugin.request(name, { text, ...more }, { timeoutMs: 110_000 })

let loading = null
let loadAgain = false
let askedAt = 0
let againInMs = 30_000
/** What the page shows now, to leave it alone when there's nothing new. */
let shownMark = ''

/** Asks what the change looks like now. Calls that come in the meantime become one more at the end. */
function load() {
  loadAgain = true
  return (loading ??= loadUntilDone())
}

async function loadUntilDone() {
  while (loadAgain) {
    loadAgain = false
    askedAt = Date.now()
    const asked = [text, view]
    try {
      const { againInMs: soon, ...next } = await ask('review.load', { view })
      againInMs = soon
      // Somebody chose something else in the meantime, and the next answer is about that.
      if (asked[0] !== text || asked[1] !== view) continue
      const mark = JSON.stringify(next)
      if (mark !== shownMark) show(next)
      shownMark = mark
    } catch (error) {
      if (!loadAgain) fail(error)
    }
  }
  loading = null
}

/**
 * Asks again once in a while without being told. Orca stops a worker that nobody asks anything for five
 * minutes, and then it can't tell anybody about a change. On Linux it doesn't notice changes at all.
 */
const isInSight = () => document.visibilityState === 'visible' && document.documentElement.clientWidth > 0
setInterval(() => {
  if (text && !loading && Date.now() - askedAt > againInMs && isInSight()) void load()
}, 1000)

function fail(error) {
  outline = null
  shownMark = ''
  find('top').hidden = find('main').hidden = true
  find('message').hidden = false
  find('message').replaceChildren(el('p', {}, error?.message || "This didn't work."), el('button', { type: 'button', on: { click: () => void load() } }, 'Try again'))
}

// ---- The page ------------------------------------------------------------------------------------

function show(next) {
  outline = next
  view = next.view
  find('message').hidden = true
  find('top').hidden = find('main').hidden = false
  document.title = next.title
  find('title').textContent = next.title
  find('title').title = next.why
  find('next').replaceChildren(
    el('strong', { className: next.next.tone }, next.next.title), next.next.text ? `. ${next.next.text}` : '',
    next.approval ? el('span', { className: next.approval.tone === 'neutral' ? 'muted' : next.approval.tone }, ` · ${next.approval.title}${next.approval.tone === 'success' ? '' : `. ${next.approval.text}`}`) : ''
  )
  const button = (label, isPressed, click) => el('button', { type: 'button', data: { 'aria-pressed': isPressed }, on: { click } }, label)
  find('views').replaceChildren(...(next.views.length > 1 ? next.views.map(({ id, label }) => button(label, id === view, () => setView(id))) : []))
  find('layouts').replaceChildren(button('Unified', !isSplit, () => setLayout(false)), button('Split', isSplit, () => setLayout(true)))
  // An arrow only where something has to wait. Two with the same number can go at the same time.
  find('order').replaceChildren(...(next.parts.length > 1 ? next.parts.map((part, index) => el('li', { className: index && part.step !== next.parts[index - 1].step ? 'waits' : '' }, chip(part))) : []))
  showParts(next.parts)
  showTree()
  showReading()
  if (next.shown.at !== followed) {
    // Somebody can press a file in the panel that this view leaves out.
    if (!follow(next.shown) && view !== 'all') return setView('all')
    followed = next.shown.at
  }
  track()
}

const worst = (notes) => ['danger', 'warning', 'accent'].find((tone) => notes.some((note) => note.tone === tone)) ?? 'muted'

const chip = (part) => el('button', { type: 'button', title: part.notes.map((note) => note.text).join('\n'), on: { click: () => goTo(partElements.get(part.id)) } },
  part.step ? el('span', { className: 'muted' }, part.step) : '', part.name,
  part.pull ? el('span', { className: part.pull.tone === 'success' ? 'success' : worst(part.notes) }, `#${part.pull.number} ${part.pull.label.toLowerCase()}`) : el('span', { className: worst(part.notes) }, 'no pull request'))

function setView(id) {
  view = id
  find('content').scrollTop = 0
  void load()
}

function setLayout(isNow) {
  isSplit = isNow
  habits.set('layout', isNow ? 'split' : 'unified')
  show(outline)
  for (const file of files.values()) if (file.patch) file.draw()
}

const partElements = new Map()
const keyOf = (part, group, file) => [view, part.id, part.source, group.id, file.path].join('\n')

function showParts(parts) {
  const keep = new Set()
  const sections = parts.map((part) => {
    const groups = part.groups.flatMap((group) => {
      const inside = group.files.map((file) => {
        const key = keyOf(part, group, file)
        keep.add(key)
        const known = files.get(key) ?? new FileView({ part, group, view })
        files.set(key, known)
        known.update(file, part)
        return known.element
      })
      return [group.title ? el('p', { className: 'group' }, group.title) : '', ...inside, group.moreFiles ? el('p', { className: 'file-note' }, `${plural(group.moreFiles, 'more file')}. That's too many for one page.`) : '']
    })
    const section = partElements.get(part.id) ?? el('section', { className: 'repo' })
    partElements.set(part.id, section)
    fill(section, [repoHead(part), ...groups.filter(Boolean)])
    return section
  })
  for (const [key, file] of files) if (!keep.has(key)) file.drop(key)
  for (const id of partElements.keys()) if (!parts.some((part) => part.id === id)) partElements.delete(id)
  fill(find('content'), sections.length ? sections : [el('p', { className: 'file-note' }, 'Nothing changed yet.')])
}

/** Puts these into an element. What's there already stays, and with it the reader's place, selection and focus. */
function fill(parent, children) {
  for (const child of [...parent.childNodes]) if (!children.includes(child)) child.remove()
  children.forEach((child, index) => {
    if (parent.childNodes[index] !== child) parent.insertBefore(child, parent.childNodes[index] ?? null)
  })
}

function repoHead(part) {
  const { pull, commits, moreCommits, related } = part
  const openLink = (event) => {
    event.preventDefault()
    void orca.shell.openExternal(pull.url)
  }
  return el('div', {},
    el('div', { className: 'repo-head' },
      part.step ? el('span', { className: 'step', title: 'Its place in the merge order' }, part.step) : '',
      el('h2', {}, part.repo),
      pull ? el('a', { href: pull.url, on: { click: openLink } }, `#${pull.number}`) : '',
      pull ? el('span', { className: `tag ${pull.tone}` }, pull.label) : '',
      el('span', { className: 'muted' }, part.branch ? `${part.branch}${part.into && part.into !== part.branch ? ` → ${part.into}` : ''}` : 'no branch', part.where ? ` · ${part.where[0].toLowerCase()}${part.where.slice(1)}` : ''),
      el('span', { className: 'grow' }),
      related ? el('button', { type: 'button', className: 'quiet', title: "The text that links this pull request to the others. Put it in its description.", on: { click: ({ currentTarget }) => copy(currentTarget, related) } }, 'Copy links to the others') : ''),
    part.purpose ? el('p', {}, part.purpose) : '',
    part.notes.length ? el('p', { className: 'notes' }, part.notes.map(({ tone, text: words }) => el('span', { className: tone === 'neutral' ? 'muted' : tone }, words))) : '',
    part.problem ? el('p', { className: 'warning' }, part.problem) : '',
    commits.length ? el('details', {},
      el('summary', {}, plural(commits.length + moreCommits, 'commit')),
      el('ul', { className: 'commits' }, commits.map(({ id, title, author, date, agents }) => el('li', {},
        el('code', {}, id), el('span', { className: 'name' }, title), el('span', { className: 'muted' }, `${agents.length ? agents.join(' and ') : author}, ${ago(date)}`))))) : '')
}

function copy(button, words) {
  const box = el('textarea', { value: words })
  document.body.append(box)
  box.select()
  // The only way to copy that Orca lets a page have.
  const isDone = document.execCommand('copy')
  box.remove()
  const label = button.textContent
  button.textContent = isDone ? 'Copied' : "Couldn't copy"
  setTimeout(() => (button.textContent = label), 1500)
}

// ---- One file ------------------------------------------------------------------------------------

/** What to say instead of a diff, or above it. */
const NOTES = {
  undone: 'On disk it is back to how it was before. A commit, or what is staged for the next one, still changes it.',
  conflict: 'This file has conflicts that nobody has resolved yet.',
  binary: 'This is not a text file.',
  link: "There's a link on the way to this file, so what's behind it isn't shown here.",
  large: 'This file is too large to show here.'
}
/** With one of these, there are no lines to ask for. */
const NOT_LOADED = ['binary', 'large', 'link']
const STATUS = { new: 'new', added: 'new', deleted: 'deleted', renamed: 'renamed', copied: 'copied', type: 'changed its kind' }

/** What there is to see of a file that's partly staged. */
const HALVES = { '': 'All edits', staged: 'Staged', unstaged: 'Not staged' }

/** With more lines than this, the rest waits for a press. */
const MOST_LINES = 1500

class FileView {
  constructor({ part, group, view: inView }) {
    this.asked = { view: inView, part: part.id, source: part.source, group: group.id }
    this.element = el('section', { className: 'file' })
    this.head = el('h3', { className: 'file-head' })
    this.body = el('div', {})
    this.element.append(this.head, this.body)
    this.element.view = this
    this.isOpen = null
    this.isWhole = false
    /** What to show of a file that's partly staged: 'staged', 'unstaged', or everything. */
    this.half = ''
    this.patch = null
    /** What the patch is about: how the file was then, and which half of it. */
    this.loadedMark = null
    this.loadedHalf = ''
  }

  update(file, part) {
    if (!file.staged) this.half = ''
    const isNew = this.file?.mark !== file.mark || this.file.staged !== file.staged
    this.file = file
    this.isOnDisk = part.isOnDisk && file.status !== 'deleted' && view !== 'pull'
    // Something that somebody has already seen starts closed, and so does what nobody reads.
    this.isOpen ??= file.seen !== 'viewed' && !file.isFolded && file.status !== 'deleted'
    if (isNew && this.loadedMark && file.seen !== 'viewed') this.isOpen ||= file.seen === 'changed'
    this.drawHead()
    // What nobody could read before can be there again.
    if (this.patch && (isNew || this.patch.isMissing)) void this.load()
    else if (!this.patch) this.wait()
  }

  drawHead() {
    const { path, from, status, added, removed, seen, isFolded, isLoose } = this.file
    const cut = path.lastIndexOf('/') + 1
    this.element.classList.toggle('is-closed', !this.isOpen)
    this.head.replaceChildren(
      el('button', { type: 'button', className: 'fold', title: this.isOpen ? 'Close' : 'Open', data: { 'aria-expanded': this.isOpen, 'aria-label': `${this.isOpen ? 'Close' : 'Open'} ${path}` }, on: { click: () => this.toggle() } }),
      el('span', { className: 'path' }, from ? el('span', { className: 'muted' }, `${from} → `) : '', el('span', { className: 'muted' }, path.slice(0, cut)), path.slice(cut)),
      STATUS[status] ? el('span', { className: 'tag' }, STATUS[status]) : '',
      isLoose && view === 'all' ? el('span', { className: 'tag warning' }, 'not committed') : '',
      isFolded && !this.isOpen ? el('span', { className: 'tag' }, 'generated') : '',
      seen === 'changed' ? el('span', { className: 'tag accent' }, 'changed since you viewed it') : '',
      el('span', {}, added ? el('ins', {}, `+${number(added)}`) : '', added && removed ? ' ' : '', removed ? el('del', {}, `−${number(removed)}`) : ''),
      el('span', { className: 'actions' },
        this.isOpen && this.file.staged ? el('span', { className: 'switch', role: 'group', ariaLabel: `What to show of ${path}` },
          Object.entries(HALVES).map(([half, words]) => el('button', { type: 'button', data: { 'aria-pressed': half === this.half }, on: { click: () => this.setHalf(half) } }, words))) : '',
        this.isOpen && this.canGrow() ? el('button', { type: 'button', className: 'quiet', on: { click: () => this.setWhole(!this.isWhole) } }, this.isWhole ? 'Only the changes' : 'Whole file') : '',
        this.isOnDisk ? el('button', { type: 'button', className: 'quiet', title: 'Open this file in Orca', on: { click: () => void this.openFile() } }, 'Open') : '',
        el('label', { className: 'viewed-box', title: this.half ? 'This is for all edits of the file, so go back to those first.' : 'Viewed. It comes back when the file changes again.' },
          el('input', { type: 'checkbox', disabled: !this.canView(), checked: !this.half && seen === 'viewed', on: { change: ({ target }) => void this.setViewed(target.checked) } }), 'Viewed')))
  }

  /** Who only looks at one half hasn't read the file, and neither has anybody while its lines are still on their way. */
  canView() {
    if (this.half) return false
    if (!this.isOpen) return true
    return this.patch ? !this.loadedHalf && this.loadedMark === this.file.mark : NOT_LOADED.includes(this.file.note)
  }

  /** What Git says about the lines that are there: a new file can have been staged before, and only changed since then. */
  statusNow = () => this.patch?.status ?? this.file.status

  canGrow = () => Boolean(this.patch?.hunks.length) && !['added', 'new', 'deleted'].includes(this.statusNow())

  toggle(isNow = !this.isOpen) {
    this.isOpen = isNow
    // One that's closed stands for all of it.
    if (!isNow && this.half) Object.assign(this, { half: '', patch: null, isLoading: null })
    this.drawHead()
    if (!isNow) this.body.replaceChildren()
    else if (this.patch) this.draw()
    else this.wait()
  }

  /** Until it comes into view, there's only room for it. */
  wait() {
    if (!this.isOpen) return this.body.replaceChildren()
    const { note, added, removed } = this.file
    if (NOT_LOADED.includes(note)) return this.body.replaceChildren(el('p', { className: 'file-note' }, NOTES[note]))
    const lines = Math.min(40, added + removed + 6)
    this.body.replaceChildren(el('div', { className: 'is-waiting' }, el('p', { className: 'file-note' }, 'Loading…')))
    this.body.style.minHeight = `${lines * 20}px`
    seenSoon.observe(this.element)
  }

  async load() {
    const { file: { mark, path, staged }, isWhole, half } = this
    seenSoon.unobserve(this.element)
    const wanted = [mark, staged, isWhole, half].join(' ')
    if (this.isLoading === wanted) return
    this.isLoading = wanted
    try {
      const answer = await inLine(() => ask('review.patch', { ...this.asked, path, isWhole, half }))
      // It changed again meanwhile, or somebody wants to see more or less of it, and another answer is on its way.
      if (this.isLoading !== wanted) return
      this.loadedMark = mark
      this.loadedHalf = half
      this.patch = { ...answer, ...readPatch(answer.text), isBinary: answer.isBinary || readPatch(answer.text).isBinary }
      if (this.isOpen) this.draw()
      this.drawHead()
    } catch (error) {
      if (this.isLoading !== wanted) return
      this.body.style.minHeight = ''
      this.body.replaceChildren(el('p', { className: 'file-note' }, error?.message || "This didn't work.", ' ', el('button', { type: 'button', className: 'quiet', on: { click: () => void this.load() } }, 'Try again')))
    } finally {
      if (this.isLoading === wanted) this.isLoading = null
    }
  }

  draw() {
    const { hunks, notes, isBinary, isTooLarge, isLinked, isMissing } = this.patch
    const note = isTooLarge ? NOTES.large : isBinary ? NOTES.binary : isLinked ? NOTES.link : isMissing ? "Git can't compare this file anymore." : [!this.half && NOTES[this.file.note], ...notes].filter(Boolean).join(' ')
    const words = note || (hunks.length ? '' : this.statusNow() === 'renamed' ? 'Only its name changed.' : 'This file is empty.')
    this.body.style.minHeight = ''
    this.body.replaceChildren(...[words && el('p', { className: 'file-note' }, words), hunks.length && drawDiff(hunks, languageOf(this.file.path))].filter(Boolean))
  }

  setWhole(isNow) {
    this.isWhole = isNow
    void this.load()
  }

  setHalf(half) {
    if (half === this.half) return
    this.half = half
    this.drawHead()
    void this.load()
  }

  async setViewed(isViewed) {
    this.file = { ...this.file, seen: isViewed ? 'viewed' : 'new' }
    this.toggle(!isViewed)
    showTree()
    showReading()
    // Closing a long file must not lose the reader's place.
    if (isViewed && this.element.getBoundingClientRect().top < find('content').getBoundingClientRect().top) goTo(this.element)
    await ask('review.mark', { ...this.asked, path: this.file.path, mark: this.file.mark, isViewed }).catch(() => {
      // Then the page shows something that isn't true.
      if (isViewed) this.toggle(true)
      shownMark = ''
      void load()
    })
  }

  async openFile() {
    await ask('review.open', { ...this.asked, path: this.file.path }).catch((error) => {
      this.head.append(el('span', { className: 'warning' }, error?.message || "Couldn't open it."))
    })
  }

  drop(key) {
    seenSoon.unobserve(this.element)
    files.delete(key)
  }
}

/** Loads a patch a little before somebody gets there. */
const seenSoon = new IntersectionObserver((entries) => {
  for (const { isIntersecting, target } of entries) if (isIntersecting) void target.view.load()
}, { root: find('content'), rootMargin: '1200px 0px' })

/** A few at a time, so that a fast scroll doesn't start a hundred. */
let running = 0
const line = []
async function inLine(work) {
  if (running >= 4) await new Promise((resolve) => line.push(resolve))
  running++
  try {
    return await work()
  } finally {
    running--
    // Where the reader is now matters more than where they came from.
    line.pop()?.()
  }
}

// ---- The lines of a diff -------------------------------------------------------------------------

function drawDiff(hunks, language) {
  // Half of the page would be empty for a new file.
  const isWide = isSplit && hunks.some(({ lines }) => lines.some(({ kind }) => kind !== lines[0].kind))
  const columns = isWide ? ['numbers', 'half', 'numbers', 'half'] : ['numbers', 'numbers', '']
  const rows = hunks.flatMap((hunk, index) => rowsOf(hunk, { language, isWide, isFirst: index === 0, colSpan: columns.length }))
  const body = el('tbody', {})
  const table = el('table', { className: 'diff' }, el('colgroup', {}, columns.map((className) => el('col', { className }))), body)
  const more = (from) => {
    body.append(...rows.slice(from, from + MOST_LINES).map((row) => row()))
    const left = rows.length - from - MOST_LINES
    if (left <= 0) return
    const button = el('button', { type: 'button', className: 'quiet', on: { click: () => { holder.remove(); more(from + MOST_LINES) } } }, `Show ${plural(Math.min(left, MOST_LINES), 'more line')} of ${number(left)}`)
    const holder = el('tr', { className: 'hunk' }, el('td', { colSpan: columns.length }, button))
    body.append(holder)
  }
  more(0)
  return table
}

const SIGNS = { '+': 'added', '-': 'removed', ' ': '' }

/** The rows of one hunk, as functions: only the ones that somebody looks at get made. */
function rowsOf({ title, oldStart, newStart, lines }, { language, isWide, isFirst, colSpan }) {
  // A comment over several lines can start in a removed line, and that says nothing about the new ones.
  const inside = { old: null, new: null }
  const colored = new Map()
  for (const item of lines) {
    const side = item.kind === '-' ? 'old' : 'new'
    const { pieces, inside: next } = highlight(item.text, language, inside[side])
    inside[side] = next
    if (item.kind === ' ') inside.old = next
    colored.set(item, mix(pieces, item.parts))
  }
  const code = (item) => {
    if (!item) return el('td', { className: 'code nothing' })
    const pieces = colored.get(item).map(({ text: words, kind, isChanged }) => (kind || isChanged ? el('span', { className: `${kind}${isChanged ? ' changed' : ''}` }, words) : words))
    return el('td', { className: `code ${SIGNS[item.kind]}`, data: { 'data-sign': item.kind } }, pieces, item.hasNoEnd ? el('span', { className: 'no-end', title: 'There is no line break at the end of the file' }, ' ⏎̸') : '')
  }
  const no = (value, item) => el('td', { className: `no ${item ? SIGNS[item.kind] : ''}`, data: { 'data-no': value ?? '' } })
  const rows = []
  const isStart = isFirst && oldStart <= 1 && newStart <= 1
  if (!isStart) rows.push(() => el('tr', { className: 'hunk' }, el('td', { colSpan }, title || `Line ${number(newStart)}`)))
  if (!isWide) {
    rows.push(...lines.map((item) => () => el('tr', {}, no(item.old, item), no(item.new, item), code(item))))
    return rows
  }
  for (const { same, removed, added } of pairsIn(lines)) {
    if (same) rows.push(() => el('tr', {}, no(same.old), code(same), no(same.new), code(same)))
    for (let i = 0; i < Math.max(removed.length, added.length); i++) {
      rows.push(() => el('tr', {}, no(removed[i]?.old, removed[i]), code(removed[i]), no(added[i]?.new, added[i]), code(added[i])))
    }
  }
  return rows
}

// ---- Finding the way -----------------------------------------------------------------------------

const all = () => [...files.values()].sort((a, b) => (a.element.compareDocumentPosition(b.element) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1))

function showReading() {
  const list = [...files.values()]
  const viewed = list.filter(({ file }) => file.seen === 'viewed').length
  find('reading').textContent = viewed ? `${viewed} of ${plural(list.length, 'file')} viewed` : plural(list.length, 'file')
}

let current = null

function showTree() {
  const wanted = find('filter').value.trim().toLowerCase()
  const parts = outline.parts.map((part) => {
    const known = part.groups.flatMap((group) => group.files.map((file) => files.get(keyOf(part, group, file))))
    const shown = known.filter(({ file }) => !wanted || `${part.repo}/${file.path}`.toLowerCase().includes(wanted))
    if (!shown.length) return null
    let folder = null
    const rows = shown.flatMap((item) => {
      const { path, seen, status, added, removed } = item.file
      const cut = path.lastIndexOf('/')
      const here = path.slice(0, Math.max(0, cut))
      const title = here === folder || !here ? [] : [el('p', { className: 'folder' }, here)]
      folder = here
      const button = el('button', { type: 'button', className: seen === 'viewed' ? 'viewed' : '', title: path, data: { 'aria-current': item === current }, on: { click: () => choose(item) } },
        el('span', { className: `mark${seen === 'changed' ? ' accent' : ''}` }, seen === 'viewed' ? '✓' : seen === 'changed' ? '●' : ''),
        el('span', { className: 'name' }, status === 'deleted' ? el('del', {}, path.slice(cut + 1)) : path.slice(cut + 1)),
        el('small', {}, added ? el('ins', {}, `+${number(added)}`) : '', removed ? el('del', {}, ` −${number(removed)}`) : ''))
      item.row = button
      return [...title, button]
    })
    const viewed = known.filter(({ file }) => file.seen === 'viewed').length
    return el('section', {}, el('h2', {}, part.name, el('span', { className: 'muted' }, `${viewed}/${known.length}`)), ...rows)
  }).filter(Boolean)
  find('tree').replaceChildren(...(parts.length ? parts : [el('p', { className: 'file-note' }, wanted ? 'No file with this name.' : 'No files.')]))
}

const goTo = (element) => element?.scrollIntoView({ block: 'start' })

function setCurrent(item) {
  if (current === item) return
  current?.row?.setAttribute('aria-current', 'false')
  current = item
  current?.row?.setAttribute('aria-current', 'true')
  current?.row?.scrollIntoView({ block: 'nearest' })
}

function choose(item) {
  if (!item) return
  if (!item.isOpen) item.toggle(true)
  setCurrent(item)
  goTo(item.element)
  if (isNarrow()) showFiles(false)
}

/** Goes to what somebody pressed in the panel. Says whether it's here. */
function follow({ part, path }) {
  if (!part) return true
  const file = path && [...files.values()].find((item) => item.asked.part === part && item.file.path === path)
  // The list in the panel has all edits of it.
  if (file) file.setHalf('')
  if (path) choose(file)
  else goTo(partElements.get(part))
  return Boolean(path ? file : partElements.has(part))
}

/** The file at the top of the page now. */
let isTracking = false
function track() {
  if (isTracking) return
  isTracking = true
  requestAnimationFrame(() => {
    isTracking = false
    const top = find('content').getBoundingClientRect().top + 60
    const here = all().findLast(({ element }) => element.getBoundingClientRect().top <= top)
    setCurrent(here ?? all()[0] ?? null)
  })
}

const isNarrow = () => matchMedia('(max-width: 760px)').matches
function showFiles(isNow) {
  find('files').hidden = !isNow
  find('toggle-files').setAttribute('aria-expanded', String(isNow))
}

/** One key for each step of a review, as on GitHub. */
function press(event) {
  if (event.target.matches('input[type=search]') || event.ctrlKey || event.metaKey || event.altKey || !outline) {
    if (event.key === 'Escape' && event.target === find('filter')) find('content').focus()
    return
  }
  const list = all()
  const index = list.indexOf(current)
  const actions = {
    j: () => choose(list[index + 1]),
    k: () => choose(list[index - 1]),
    v: () => {
      if (!current) return
      if (current.half) return current.setHalf('')
      if (!current.canView()) return
      const isViewed = current.file.seen !== 'viewed'
      void current.setViewed(isViewed)
      if (isViewed) choose([...list.slice(index + 1), ...list.slice(0, index)].find(({ file }) => file.seen !== 'viewed'))
    },
    '/': () => {
      showFiles(true)
      find('filter').focus()
    }
  }
  if (!actions[event.key]) return
  event.preventDefault()
  actions[event.key]()
}

find('filter').addEventListener('input', showTree)
find('toggle-files').addEventListener('click', () => showFiles(find('files').hidden))
find('toggle-files').title = 'Show or hide the files. Keys: J and K for the next and the previous file, V when you viewed one, / to filter.'
find('content').addEventListener('scroll', track, { passive: true })
document.addEventListener('keydown', press)
if (isNarrow()) showFiles(false)

orca.plugin.on('changed', () => text && void load())
orca.document.onDidChange(({ content }) => {
  const wanted = content.text === text ? view : viewIn(content.text)
  if (wanted !== view) find('content').scrollTop = 0
  view = wanted
  text = content.text
  void load()
})
