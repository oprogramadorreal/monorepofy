// The panel in Orca's right sidebar. The first tab has every change in progress, and then one of them with all its
// repositories, in the words of view.mjs. The others are in repositories.tsx and reviews.tsx. Orca draws all of it with its
// own controls.
import {
  Badge, Box, Button, Callout, Collapsible, EmptyState, Heading, Link, List, ListItem, read, Row, Separator, set,
  Skeleton, Stack, Tab, Tabs, Text, update
} from 'orca'
import { Apart, Top } from './group'
import { folds, goTo, open, openSourceControl, problem, refresh, review, reviews, show, tab, view, workspace } from './live'
import { Ago, Notes, plural, Problems, PullRequest, Refresh } from './pieces'
import type { Card, Detail, File, Part, Size, View, Way, Workspace } from './protocol'
import { Repositories } from './repositories'
import { Reviews } from './reviews'

export { setup } from './live'

const inFull = (count: number) => count.toLocaleString('en-US')

// ---- The list ------------------------------------------------------------------------------------

function Changed({ size }: { size: Size }) {
  return (
    <Text size="xs" muted>
      {plural(size.files, 'file')} <Text size="xs" tone="success">+{inFull(size.added)}</Text> <Text size="xs" tone="danger">−{inFull(size.removed)}</Text>
    </Text>
  )
}

/** How far somebody got with reading it. */
function readingOf({ files, viewed, changedAgain }: Size) {
  if (changedAgain) return `${plural(changedAgain, 'file')} changed since you viewed ${changedAgain === 1 ? 'it' : 'them'}`
  if (viewed && viewed === files) return 'All viewed'
  return viewed ? `${viewed} of ${files} viewed` : ''
}

function ChangeItem({ card }: { card: Card }) {
  const { title, way, next, size, uncommitted, approval, place, elsewhere, changedAt } = card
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
          {uncommitted > 0 && <Text size="xs" tone="warning">{inFull(uncommitted)} not committed</Text>}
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
  const { project, group, changes, finished, loose, waiting, quiet, older, leftOut } = found
  const mine = changes.filter(({ isHere }) => isHere)
  const others = changes.filter(({ isHere }) => !isHere)
  const isEmpty = !changes.length && !loose.length && !waiting.length
  return (
    <Stack gap="md">
      <Top found={found}>{`${plural(project.repos, 'repository', 'repositories')}${group?.isTogether ? ` · you're in ${group.mine}` : ''}`}</Top>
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
          <Collapsible
            title={`${leftOut.length} not in this ${group?.isTogether ? 'group' : 'Orca project'}`}
            description={group?.isTogether ? "They're in the same folder. Add them to Orca and move them into the group to see them here." : "They're in the same folder. Add them in Orca's project settings to see them here."}
          >
            <Text size="xs" muted>{leftOut.join(', ')}</Text>
          </Collapsible>
        )}
      </Stack>
    </Stack>
  )
}

// ---- One change ----------------------------------------------------------------------------------

const STATUS_WORDS: Record<string, string> = { A: 'new', D: 'deleted', R: 'renamed', C: 'copied', undone: 'staged, then undone' }
/** A longer list scrolls on its own, and what's below it stays close. In pixels. */
const HIGHEST_LIST = 400
/** With more files than this in all of the lists together, each one gets shorter. Orca refuses a panel with too much in it. */
const MOST_FILES = 250

/** The files by folder. The ones without a folder come first, or they would look like a part of the one above them. */
function foldersOf(files: File[]) {
  const folders = new Map<string, File[]>([['', []]])
  for (const file of files) {
    const folder = file.path.slice(0, Math.max(0, file.path.lastIndexOf('/')))
    folders.set(folder, [...(folders.get(folder) ?? []), file])
  }
  return [...folders]
}

function FileItem({ file, onPress }: { file: File; onPress: () => void }) {
  const { path, status, added, removed, seen } = file
  const isAgain = seen === 'changed'
  const about = [STATUS_WORDS[status], added > 0 && `+${inFull(added)}`, removed > 0 && `−${inFull(removed)}`, isAgain && 'changed again'].filter(Boolean).join(' ')
  return (
    <ListItem icon={seen === 'viewed' ? 'check' : 'file'} onPress={onPress}>
      <Row justify="between" gap="sm" wrap>
        <Text size="sm" truncate>{path.slice(path.lastIndexOf('/') + 1)}</Text>
        {about && <Text size="xs" tone={isAgain ? 'accent' : 'neutral'} muted={!isAgain}>{about}</Text>}
      </Row>
    </ListItem>
  )
}

const OpenWorkspace = ({ root }: { root: string }) => <Button size="sm" variant="outline" onPress={() => goTo(root)}>Open workspace</Button>

/**
 * What isn't committed in a repository, or what is. A file that somebody committed and changed again is in both, each time
 * with other lines, and pressing it shows those.
 */
function Half({ part, change, way, most }: { part: Part; change: Detail; way: Extract<Way, 'loose' | 'committed'>; most: number }) {
  const { size, files, more, problem: why } = part[way]
  if (why) return <Text size="xs" tone="warning">{why}</Text>
  if (!files.length) return null
  const key = `${part.id}\n${way}`
  const isLoose = way === 'loose'
  const known = read(folds)
  const isOpen = known[key] ?? isLoose
  const fold = (what: string, isNow: boolean) => update(folds, (now) => ({ ...now, [what]: isNow }))
  const isUnfolded = (folder: string) => known[`${key}\n${folder}`] ?? true
  const rest = more + Math.max(0, files.length - most)
  const title = isLoose ? 'Not committed' : 'Committed'
  return (
    <Stack gap="xs">
      {/* Orca's own Collapsible can't have a color, and that's how to tell the two apart at a glance. */}
      <Row justify="between" gap="sm">
        <Button variant="ghost" size="sm" tone={isLoose ? 'warning' : 'neutral'} icon={isOpen ? 'expand' : 'next'} tooltip={`${isOpen ? 'Hide' : 'Show'} these files`} onPress={() => fold(key, !isOpen)}>{title}</Button>
        <Changed size={size} />
      </Row>
      {isOpen && (
        <Box paddingX="sm" gap="xs">
          {/* Not Orca's Tree: when the panel changes in the moment of a press, Orca loses the press, and that row of a Tree
              doesn't listen anymore. */}
          <Box maxHeight={HIGHEST_LIST} scroll="y">
            <List label={`${title} in ${part.repo}`}>
              {foldersOf(files.slice(0, most)).flatMap(([folder, inside]) => [
                folder !== '' && <ListItem key={`${folder}/`} icon={isUnfolded(folder) ? 'expand' : 'next'} onPress={() => fold(`${key}\n${folder}`, !isUnfolded(folder))}><Text size="sm" muted truncate>{folder}</Text></ListItem>,
                isUnfolded(folder) && inside.map((file) => <FileItem key={file.path} file={file} onPress={() => review(change, way, { part: part.id, path: file.path })} />)
              ])}
            </List>
          </Box>
          {rest > 0 && <Text size="xs" muted>And {plural(rest, 'more file')} in the review.</Text>}
        </Box>
      )}
    </Stack>
  )
}

function Repository({ part, change, most }: { part: Part; change: Detail; most: number }) {
  return (
    <Stack gap="xs">
      <Row justify="between" gap="sm">
        <Row gap="sm">
          {part.step && <Text size="xs" muted>{part.step}</Text>}
          <Text weight="semibold">{part.repo}</Text>
        </Row>
        {part.pull && <PullRequest pull={part.pull} />}
      </Row>
      {part.purpose && <Text size="sm">{part.purpose}</Text>}
      {(!change.branch || part.where) && <Text size="xs" muted>{[!change.branch && (part.branch ?? 'No branch'), part.where].filter(Boolean).join(' · ')}</Text>}
      {part.root && !change.place && <Row><OpenWorkspace root={part.root} /></Row>}
      <Notes notes={part.notes} />
      <Half part={part} change={change} way="loose" most={most} />
      <Half part={part} change={change} way="committed" most={most} />
    </Stack>
  )
}

function OneChange({ found, change }: { found: View; change: Detail }) {
  const { title, why, authors, branch, next, approval, reason, parts, place, elsewhere, isHere, untouched, size, uncommitted } = change
  const reading = readingOf(size)
  // Without a commit, that's the same as everything.
  const isBoth = uncommitted > 0 && parts.some(({ committed }) => committed.files.length)
  const listed = parts.reduce((sum, { loose, committed }) => sum + loose.files.length + committed.files.length, 0)
  const most = listed > MOST_FILES ? Math.floor(MOST_FILES / parts.length / 2) : listed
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
              {next.inSourceControl && !next.places.length && <Button size="sm" variant="outline" onPress={() => openSourceControl(place)}>Open Source Control</Button>}
              {next.places.map((item) => <Button key={item.root} size="sm" variant="outline" onPress={() => openSourceControl(item)}>{`Source Control of ${item.repo}`}</Button>)}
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
            <Button variant="solid" tone="accent" icon="file-text" onPress={() => review(change, 'all')}>Review all changes</Button>
            {isBoth && <Button variant="outline" tooltip="Only what's different since the last commit in each repository" onPress={() => review(change, 'loose')}>{`Only uncommitted (${inFull(uncommitted)})`}</Button>}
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
              <Repository part={part} change={change} most={most} />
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

/** Why there's nothing to say about this workspace, or null when there is. */
function whyNothing(where: Workspace | null, found: View | null) {
  if (where === null) return { title: 'No workspace open', description: 'Open a folder that holds several Git repositories.' }
  if (!where.isOnThisComputer || !found) return { title: 'Only for this computer', description: "This workspace is on another computer, and the panel can't read its files." }
  if (found.project.repos < 2) return { title: 'Only one repository here', description: "This panel is for projects with several. Open the folder that holds them, or put them in one group in Orca's sidebar." }
  return null
}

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
  const why = whyNothing(where, found)
  // One repository can still have several folders here. That's not enough for the panel, but its group is.
  const nothing = found?.group && !found.group.isTogether && found.project.repos < 2 ? <Stack gap="md"><Problems found={found} /><Apart group={found.group} /></Stack> : why && <EmptyState icon="layers" title={why.title} description={why.description} />
  const count = read(reviews)?.count ?? 0
  // What waits for somebody is the same in every workspace.
  return (
    <Tabs label="Monorepofy" value={read(tab)} onChange={(value) => set(tab, value)}>
      <Tab value="changes" label="Changes">{nothing || !found ? nothing : found.detail && read(open) ? <OneChange found={found} change={found.detail} /> : <Overview found={found} />}</Tab>
      <Tab value="repositories" label="Repositories">{nothing || !found ? nothing : <Repositories found={found} />}</Tab>
      <Tab value="reviews" label={count ? `Reviews (${count})` : 'Reviews'}><Reviews /></Tab>
    </Tabs>
  )
}

export default function Panel() {
  return <Box padding="sm"><Screen /></Box>
}
