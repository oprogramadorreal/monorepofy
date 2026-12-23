// The panel in Orca's right sidebar: every change in progress, and then one of them with all its
// repositories. Orca draws it with its own controls. The words come from view.mjs.
import {
  atom, Badge, Box, Button, Callout, Collapsible, EmptyState, Heading, IconButton, Link, List, ListItem, on, plugin,
  read, RelativeTime, Row, Separator, set, Skeleton, Stack, Text, Tree, update, type PanelContext, type TreeItem
} from 'orca'
import type { Card, Detail, File, Note, Part, Size, View, Workspace } from './protocol'

/** Undefined until the first look. */
const workspace = atom<Workspace | null | undefined>(undefined)
const view = atom<View | null>(null)
/** The change that's open. Its parts are how to find it again when an agent gives it another name. */
const open = atom<{ id: string; parts: string[] } | null>('open', null, { persist: 'workspace' })
/** The repositories whose files are showing. */
const unfolded = atom<string[]>([])
const problem = atom('')
const isRefreshing = atom(false)

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))
const plural = (count: number, one: string, many = `${one}s`) => `${count.toLocaleString('en-US')} ${count === 1 ? one : many}`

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
      set(problem, '')
      const detail = seen.view?.detail
      // It's gone, or it has another name now.
      if (wanted && seen.view && !detail) set(open, null)
      else if (detail && (detail.id !== wanted?.id || detail.parts.length !== wanted.parts.length)) set(open, { id: detail.id, parts: detail.parts.map(({ id }) => id) })
    } catch (error) {
      set(problem, message(error))
    }
  }
  looking = undefined
  set(isRefreshing, false)
  clearTimeout(timer)
  timer = setTimeout(() => isVisible() && void look(), againInMs)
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
        set(unfolded, [])
        // Until the answer is here, an old one is better than nothing. But not in a place without any.
        if (!context) {
          set(workspace, null)
          set(view, null)
        }
      }
      if (context) void look()
    }),
    plugin.on('changed', () => isVisible() && void look()),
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

function show(change: { id: string } | null) {
  set(open, change && { id: change.id, parts: [] })
  set(unfolded, [])
  void look()
}

async function attempt(work: () => Promise<unknown>) {
  try {
    await work()
    set(problem, '')
  } catch (error) {
    set(problem, message(error))
  }
}

const review = ({ id, parts }: Detail, more: { part?: string; path?: string } = {}) =>
  attempt(() => plugin.request('openReview', { ...here(), id, parts: parts.map((part) => part.id), ...more }))

const goTo = (root: string) => attempt(() => plugin.request('openWorkspace', { root }))
const openSourceControl = ({ place }: Card) => attempt(() => plugin.request('openSourceControl', { ...here(), ...(place && { root: place.root }) }))

function refresh() {
  isUrgent = true
  set(isRefreshing, true)
  void look()
}

// ---- The list ------------------------------------------------------------------------------------

function Changed({ size }: { size: Size }) {
  return (
    <Text size="xs" muted>
      {plural(size.files, 'file')} <Text size="xs" tone="success">+{size.added.toLocaleString('en-US')}</Text> <Text size="xs" tone="danger">−{size.removed.toLocaleString('en-US')}</Text>
    </Text>
  )
}

/** As small as the words around it. On its own, Orca draws a time larger. */
const Ago = ({ at }: { at: number }) => <Text size="xs" muted><RelativeTime at={at} muted /></Text>

/** How far somebody got with reading it. */
function readingOf({ files, viewed, changedAgain }: Size) {
  if (changedAgain) return `${plural(changedAgain, 'file')} changed since you viewed ${changedAgain === 1 ? 'it' : 'them'}`
  if (viewed && viewed === files) return 'All viewed'
  return viewed ? `${viewed} of ${files} viewed` : ''
}

function ChangeItem({ card }: { card: Card }) {
  const { title, way, next, size, approval, place, elsewhere, changedAt } = card
  const reading = readingOf(size)
  return (
    <ListItem onPress={() => show(card)}>
      <Stack gap="xs">
        {/* As the title of the item, Orca would cut it after one line. */}
        <Text size="sm">{title}</Text>
        {way && <Text size="xs" muted>{way}</Text>}
        <Text size="xs" tone={next.tone} weight="medium">{next.title}</Text>
        {approval && <Text size="xs" tone={approval.tone} muted={approval.tone === 'neutral'}>{approval.title}</Text>}
        <Row gap="sm" wrap>
          {size.files > 0 && <Changed size={size} />}
          {reading && <Text size="xs" tone={size.changedAgain ? 'accent' : 'neutral'} muted={!size.changedAgain}>{reading}</Text>}
          {place && place.name !== title && !card.isHere && <Text size="xs" muted>in {place.name}</Text>}
          {elsewhere && <Text size="xs" muted>in {elsewhere}</Text>}
          {changedAt && <Ago at={changedAt} />}
        </Row>
      </Stack>
    </ListItem>
  )
}

function Changes({ title, cards }: { title: string; cards: Card[] }) {
  if (!cards.length) return null
  return (
    <Stack gap="xs">
      <Heading level={3}>{title}</Heading>
      <List label={title}>{cards.map((card) => <ChangeItem key={card.id} card={card} />)}</List>
    </Stack>
  )
}

function Overview({ found }: { found: View }) {
  const { project, changes, finished, loose, waiting, quiet, older, leftOut } = found
  const mine = changes.filter(({ isHere }) => isHere)
  const others = changes.filter(({ isHere }) => !isHere)
  const isEmpty = !changes.length && !loose.length && !waiting.length
  return (
    <Stack gap="md">
      <Row justify="between">
        <Stack gap="none">
          <Heading level={2}>{project.name}</Heading>
          <Text size="xs" muted>{plural(project.repos, 'repository', 'repositories')}</Text>
        </Stack>
        <Refresh found={found} />
      </Row>
      <Problems found={found} />
      {isEmpty && <EmptyState icon="layers" title="Nothing in progress" description="As soon as an agent or you change something in one of these repositories, it's here. So are open pull requests." />}
      <Changes title="In this workspace" cards={mine} />
      <Changes title={mine.length ? 'Other changes' : 'In progress'} cards={others} />
      {waiting.length > 0 && (
        <Stack gap="xs">
          <Heading level={3}>Just started</Heading>
          <List label="Just started">{waiting.map(({ id, title, text }) => <ListItem key={id} title={title} description={text} />)}</List>
        </Stack>
      )}
      {loose.length > 0 && (
        <Stack gap="xs">
          <Heading level={3}>Not on a branch yet</Heading>
          <Text size="xs" muted>Nobody can tell these apart from other work until they're on a branch of their own.</Text>
          <List label="Not on a branch yet">
            {loose.map(({ id, repo, text, size }) => (
              <ListItem key={id} title={repo} description={text} onPress={() => show({ id })}>
                <Changed size={size} />
              </ListItem>
            ))}
          </List>
        </Stack>
      )}
      <Stack gap="none">
        {finished.length > 0 && (
          <Collapsible title={`Finished (${finished.length})`}>
            <List label="Finished">{finished.map((card) => <ChangeItem key={card.id} card={card} />)}</List>
          </Collapsible>
        )}
        {quiet.length > 0 && (
          <Collapsible title={`${plural(quiet.length, 'repository', 'repositories')} without changes`}>
            <Text size="xs" muted>{quiet.join(', ')}</Text>
          </Collapsible>
        )}
        {older.length > 0 && (
          <Collapsible title={plural(older.length, 'older branch', 'older branches')} description="Nobody touched them in 30 days, and they have no open pull request.">
            <List label="Older branches">
              {older.map(({ repo, branch, at }) => (
                <ListItem key={`${repo} ${branch}`} title={branch} description={repo}>
                  <Ago at={at} />
                </ListItem>
              ))}
            </List>
          </Collapsible>
        )}
        {leftOut.length > 0 && (
          <Collapsible title={`${leftOut.length} not in this Orca project`} description="They're in the same folder. Add them in Orca's project settings to see them here.">
            <Text size="xs" muted>{leftOut.join(', ')}</Text>
          </Collapsible>
        )}
      </Stack>
    </Stack>
  )
}

function Refresh({ found }: { found: View }) {
  return (
    <Row gap="xs">
      {found.github.isUsed && found.github.at && (
        <Text size="xs" muted>
          GitHub <RelativeTime at={found.github.at} muted />
        </Text>
      )}
      <IconButton icon="refresh" label="Look again" size="sm" disabled={read(isRefreshing)} onPress={refresh} />
    </Row>
  )
}

function Problems({ found }: { found: View }) {
  const { github, problems } = found
  return (
    <>
      {read(problem) && <Callout tone="danger">{read(problem)}</Callout>}
      {github.problem && (
        <Callout tone="warning" title="Pull requests may be missing or out of date">
          <Text size="xs">{github.problem}</Text>
        </Callout>
      )}
      {github.missing.length > 0 && (
        <Callout tone="neutral" title="No access on GitHub">
          <Text size="xs">Your GitHub account can't see {github.missing.join(', ')}.</Text>
        </Callout>
      )}
      {problems.map((text) => <Callout key={text} tone="warning"><Text size="xs">{text}</Text></Callout>)}
    </>
  )
}

// ---- One change ----------------------------------------------------------------------------------

function Notes({ notes }: { notes: Note[] }) {
  if (!notes.length) return null
  return (
    <Row gap="sm" wrap>
      {notes.map(({ tone, text }) => <Text key={text} size="xs" tone={tone} muted={tone === 'neutral'}>{text}</Text>)}
    </Row>
  )
}

const STATUS_WORDS: Record<string, string> = { A: 'new', D: 'deleted', R: 'renamed', C: 'copied' }

/** The files by folder, as a tree that a long list still fits in. */
function treeOf(files: File[]): TreeItem[] {
  const folders = new Map<string, File[]>()
  for (const file of files) {
    const folder = file.path.slice(0, Math.max(0, file.path.lastIndexOf('/')))
    folders.set(folder, [...(folders.get(folder) ?? []), file])
  }
  const item = ({ path, status, added, removed, seen }: File): TreeItem => ({
    key: path,
    label: path.slice(path.lastIndexOf('/') + 1),
    description: [STATUS_WORDS[status], added > 0 && `+${added}`, removed > 0 && `−${removed}`, seen === 'changed' && 'changed again'].filter(Boolean).join(' '),
    icon: seen === 'viewed' ? 'check' : 'file'
  })
  return [...folders].flatMap(([folder, inside]): TreeItem[] => (folder ? [{ key: `${folder}/`, label: folder, icon: 'folder', children: inside.map(item) }] : inside.map(item)))
}

function Repository({ part, change }: { part: Part; change: Detail }) {
  const isOpen = read(unfolded).includes(part.id)
  const { size, files } = part
  return (
    <Stack gap="xs">
      <Row justify="between" gap="sm">
        <Row gap="sm">
          {part.step && <Text size="xs" muted>{part.step}</Text>}
          <Text weight="semibold">{part.repo}</Text>
        </Row>
        {part.pull && (
          <Row gap="xs">
            <Link href={part.pull.url}>#{part.pull.number}</Link>
            <Badge tone={part.pull.tone}>{part.pull.label}</Badge>
          </Row>
        )}
      </Row>
      {part.purpose && <Text size="sm">{part.purpose}</Text>}
      {(!change.branch || part.where) && <Text size="xs" muted>{[!change.branch && (part.branch ?? 'No branch'), part.where].filter(Boolean).join(' · ')}</Text>}
      <Notes notes={part.notes} />
      {files.length > 0 && (
        <Collapsible
          title={`${plural(size.files, 'file')}, +${size.added.toLocaleString('en-US')} −${size.removed.toLocaleString('en-US')}`}
          open={isOpen}
          onChange={(isNow) => update(unfolded, (now) => (isNow ? [...now, part.id] : now.filter((id) => id !== part.id)))}
        >
          {isOpen && (
            <Stack gap="xs">
              <Tree
                label={`Files in ${part.repo}`}
                items={treeOf(files)}
                defaultExpanded={treeOf(files).map(({ key }) => key)}
                onSelect={({ key }) => void (key.endsWith('/') ? null : review(change, { part: part.id, path: key }))}
              />
              {part.moreFiles > 0 && <Text size="xs" muted>And {plural(part.moreFiles, 'more file')} in the review.</Text>}
            </Stack>
          )}
        </Collapsible>
      )}
    </Stack>
  )
}

function OneChange({ found, change }: { found: View; change: Detail }) {
  const { title, why, authors, branch, next, approval, reason, parts, place, elsewhere, isHere, untouched, size } = change
  const reading = readingOf(size)
  return (
    <Stack gap="md">
      <Row justify="between">
        <Button variant="ghost" size="sm" onPress={() => show(null)}>← All changes</Button>
        <Refresh found={found} />
      </Row>
      <Problems found={found} />
      <Stack gap="xs">
        <Heading level={2}>{title}</Heading>
        {why && <Text size="sm">{why}</Text>}
        <Text size="xs" muted>{[authors.length > 0 && `By ${authors.join(' and ')}`, branch && branch !== title && `on ${branch}`, place && !isHere && `in ${place.name}`, elsewhere && `in ${elsewhere}`].filter(Boolean).join(' · ')}</Text>
      </Stack>
      <Callout tone={next.tone} title={next.title}>
        <Stack gap="sm">
          {next.text && <Text size="sm">{next.text}</Text>}
          {(next.inSourceControl || next.links.length > 0) && (
            <Row gap="sm" wrap>
              {next.inSourceControl && <Button size="sm" variant="outline" onPress={() => openSourceControl(change)}>Open Source Control</Button>}
              {next.links.map(({ label, url }) => <Link key={url} href={url}>{`Open ${label} ↗`}</Link>)}
            </Row>
          )}
        </Stack>
      </Callout>
      {approval && (
        <Row gap="sm" wrap>
          <Badge tone={approval.tone}>{approval.title}</Badge>
          {approval.text && <Text size="xs" muted>{approval.text}</Text>}
        </Row>
      )}
      {parts.length > 0 && (
        <Stack gap="xs">
          <Row gap="sm" wrap>
            <Button icon="file-text" onPress={() => review(change)}>Review all changes</Button>
            {place && !isHere && <Button variant="outline" onPress={() => goTo(place.root)}>Open workspace</Button>}
          </Row>
          {reading && <Text size="xs" tone={size.changedAgain ? 'accent' : 'neutral'} muted={!size.changedAgain}>{reading}</Text>}
        </Stack>
      )}
      {parts.length > 0 && (
        <Stack gap="sm">
          <Heading level={3}>{change.hasOrder ? 'Repositories, in merge order' : plural(parts.length, 'repository', 'repositories')}</Heading>
          {parts.map((part, index) => (
            <Stack key={part.id} gap="sm">
              {index > 0 && <Separator />}
              <Repository part={part} change={change} />
            </Stack>
          ))}
        </Stack>
      )}
      {(reason || untouched.length > 0) && (
        <Stack gap="xs">
          {reason && <Text size="xs" muted>{reason}</Text>}
          {untouched.length > 0 && <Text size="xs" muted>Nothing changed in {untouched.join(', ')}.</Text>}
        </Stack>
      )}
    </Stack>
  )
}

// ---- The panel -----------------------------------------------------------------------------------

function Screen() {
  const where = read(workspace)
  const found = read(view)
  if (where === undefined && read(problem)) {
    return (
      <Callout tone="danger" title="This didn't work">
        <Stack gap="sm">
          <Text size="sm">{read(problem)}</Text>
          <Button size="sm" variant="outline" onPress={refresh}>Try again</Button>
        </Stack>
      </Callout>
    )
  }
  if (where === undefined) return <Skeleton lines={6} label="Looking at every repository" />
  if (where === null) return <EmptyState icon="layers" title="No workspace open" description="Open a folder that holds several Git repositories." />
  if (!where.isOnThisComputer || !found) return <EmptyState icon="layers" title="Only for this computer" description="This workspace is on another computer, and the panel can't read its files." />
  if (found.project.repos < 2) {
    return <EmptyState icon="layers" title="Only one repository here" description="This panel is for projects with several. Open the folder that holds them, or add them in Orca's project settings." />
  }
  return found.detail && read(open) ? <OneChange found={found} change={found.detail} /> : <Overview found={found} />
}

export default function Panel() {
  return <Box padding="sm"><Screen /></Box>
}
