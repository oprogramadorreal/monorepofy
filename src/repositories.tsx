// The second tab of the panel: which branch every repository is on, and the buttons that fetch, pull, or go to another
// one. The words come from rows.mjs.
import {
  Badge, Button, Callout, Collapsible, Heading, Input, List, ListItem, Progress, read, RelativeTime, Row, set, Skeleton,
  Stack, Text
} from 'orca'
import { AlsoInGroup, WhyTogether } from './group'
import { act, branches, forget, goTo, isOff, job, openRepo, question, search, show, showRepo, stop, summarize, tab } from './live'
import { Ago, Notes, plural, Problems, PullRequest, Refresh } from './pieces'
import type { Action, Branch, Job, Question, Repo, Summary, View } from './protocol'

/** More than these are hard to look through, and searching is quicker. */
const MOST_SHOWN = 50

const wish = (action: Action, rows: Repo[], isOne: boolean) => act({ action, isOne, sure: [], repos: rows.map(({ repo, folder, mark }) => ({ repo, folder, mark })) })
const goHome = (rows: Repo[], isOne: boolean) => act({ action: 'switch', isOne, sure: [], repos: rows.flatMap(({ repo, folder, mark, home }) => (home ? [{ repo, folder, mark, to: home }] : [])) })

// ---- What the worker says about it ---------------------------------------------------------------

function Asked({ asked }: { asked: Question }) {
  const { tone, title, text, moves, stays, confirm, ask } = asked
  return (
    <Callout tone={tone} title={title}>
      <Stack gap="sm">
        {text && <Text size="sm">{text}</Text>}
        {moves.length > 0 && <Stack gap="none">{moves.map((item) => <Text key={item.repo} size="xs">{`${item.repo}: ${item.text}`}</Text>)}</Stack>}
        {stays.length > 0 && (
          <Stack gap="none">
            <Text size="xs" weight="medium">These stay as they are:</Text>
            {stays.map((item) => <Text key={item.text} size="xs" muted>{`${item.repos.join(', ')}: ${item.text}`}</Text>)}
          </Stack>
        )}
        <Row gap="sm">
          {confirm && ask && <Button size="sm" variant="solid" tone="accent" onPress={() => act(ask)}>{confirm}</Button>}
          <Button size="sm" variant="ghost" onPress={() => set(question, null)}>{confirm ? 'Cancel' : 'Close'}</Button>
        </Row>
      </Stack>
    </Callout>
  )
}

function Going({ now }: { now: Job }) {
  return (
    <Stack gap="xs">
      <Progress label={now.title} value={Math.round((100 * now.done) / Math.max(1, now.total))} />
      <Row justify="between" gap="sm">
        <Text size="xs" muted>{now.text}</Text>
        {now.total > 1 && <Button size="sm" variant="ghost" disabled={now.isStopping} onPress={stop}>{now.isStopping ? 'Stopping' : 'Stop'}</Button>}
      </Row>
    </Stack>
  )
}

/** Says what an agent will do before somebody presses it, because that isn't free. */
function Summarize({ summary: { state } }: { summary: Summary }) {
  const words = { none: 'Summarize changes', opening: 'Opening', open: 'Summarize again' }[state]
  return (
    <Button size="sm" variant="outline" icon="agent" tooltip="Opens your default agent in a new tab, with its usual permissions. It reads what came in, and sums it up." disabled={state === 'opening' || isOff()} onPress={summarize}>
      {words}
    </Button>
  )
}

function Done({ now, rows }: { now: Job; rows: Repo[] }) {
  // Trying again has to be about the same branch in the same folder. In a group, another workspace can show others.
  const again = now.kind === 'switch' ? [] : rows.filter(({ repo, folder, branch }) => now.failed.some((item) => item.repo === repo && item.folder === folder && item.branch === branch))
  return (
    <Callout tone={now.tone} title={now.title}>
      <Stack gap="sm">
        {now.text && <Text size="sm">{now.text}</Text>}
        {now.open.map(({ repos, text }) => (
          <Stack key={`${repos[0]} ${text}`} gap="none">
            <Text size="xs" weight="medium">{repos.join(', ')}</Text>
            <Text size="xs">{text}</Text>
          </Stack>
        ))}
        {now.fine.length > 0 && (
          <Collapsible title="What changed">
            <Stack gap="none">{now.fine.map(({ repo, text }) => <Text key={repo} size="xs" muted>{`${repo}: ${text}`}</Text>)}</Stack>
          </Collapsible>
        )}
        {now.summary?.problem && <Text size="xs" tone={now.summary.state === 'open' ? 'warning' : 'danger'}>{now.summary.problem}</Text>}
        <Row gap="sm" wrap>
          {now.summary && <Summarize summary={now.summary} />}
          {again.length > 0 && <Button size="sm" variant="outline" disabled={isOff()} onPress={() => wish(now.kind, again, now.only !== null)}>Try again</Button>}
          <Button size="sm" variant="ghost" onPress={forget}>Close</Button>
        </Row>
      </Stack>
    </Callout>
  )
}

/** On the page of one repository, only what became of that one. */
function News({ rows, only = null }: { rows: Repo[]; only?: string | null }) {
  const [asked, now] = [read(question), read(job)]
  if (now?.isRunning) return <Going now={now} />
  if (asked) return <Asked asked={asked} />
  return now && (!only || now.only === only) ? <Done now={now} rows={rows} /> : null
}

// ---- All of them ---------------------------------------------------------------------------------

function RepoItem({ row, hasBranch }: { row: Repo; hasBranch: boolean }) {
  const { repo, branch, commit, pull, notes, where } = row
  const place = [hasBranch && (branch ?? commit), where && `in ${where}`].filter(Boolean).join(' · ')
  return (
    <ListItem onPress={() => showRepo(repo)}>
      <Stack gap="xs">
        <Row justify="between" gap="sm">
          <Text size="sm">{repo}</Text>
          {pull && <Badge tone={pull.tone}>{`#${pull.number} ${pull.label}`}</Badge>}
        </Row>
        {place && <Text size="xs" muted>{place}</Text>}
        <Notes notes={notes} />
      </Stack>
    </ListItem>
  )
}

function Section({ title, rows, hasBranch = true, hasCount = true }: { title: string; rows: Repo[]; hasBranch?: boolean; hasCount?: boolean }) {
  if (!rows.length) return null
  return (
    <Stack gap="xs">
      <Heading level={3}>{hasCount ? `${title} (${rows.length})` : title}</Heading>
      <List label={title}>{rows.map((row) => <RepoItem key={row.repo} row={row} hasBranch={hasBranch} />)}</List>
    </Stack>
  )
}

function Everyone({ found }: { found: View }) {
  const { rows, home, isTask, ownBranch, fetchedAt, unfetched, away } = found.repositories
  const group = found.group?.isTogether ? found.group : null
  const others = rows.filter((row) => row.home && !row.isHome)
  const lost = rows.filter((row) => !row.home)
  const isWaiting = isOff()
  const where = home ?? (isTask ? 'the branches of the task' : 'their main branches')
  // In a group, somebody has one of them open, and can wonder what the buttons are about.
  const [mine, rest] = [rows.filter(({ isMine }) => isMine), rows.filter(({ isMine }) => !isMine)]
  const mates = rest.filter(({ branch }) => ownBranch && branch === ownBranch)
  const isListed = (row: Repo) => !row.isMine && !mates.includes(row)
  return (
    <Stack gap="md">
      <Row justify="between">
        <Stack gap="none">
          <Heading level={2}>{found.project.name}</Heading>
          <Text size="xs" muted>
            {plural(rows.length, 'repository', 'repositories')}
            {fetchedAt && <> · fetched <RelativeTime at={fetchedAt} muted /></>}
            {unfetched > 0 && ` · ${unfetched < rows.length ? `${unfetched} ` : ''}not fetched yet`}
          </Text>
        </Stack>
        <Refresh found={found} />
      </Row>
      <Problems found={found} />
      <Row gap="sm" wrap>
        <Button variant="solid" tone="accent" icon="download" disabled={isWaiting || rows.every(({ whyNoPull }) => whyNoPull)} onPress={() => wish('pull', rows, false)}>{group ? `Pull all ${rows.length}` : 'Pull all'}</Button>
        <Button variant="outline" disabled={isWaiting || rows.every(({ whyNoFetch }) => whyNoFetch)} onPress={() => wish('fetch', rows, false)}>{group ? `Fetch all ${rows.length}` : 'Fetch all'}</Button>
        {lost.length < rows.length && (
          <Button variant="outline" icon="branch" disabled={isWaiting || !others.length} onPress={() => goHome(others, false)}>{`${isTask ? 'Back' : 'Switch'} ${group && others.length ? `${others.length} ` : ''}to ${where}`}</Button>
        )}
      </Row>
      {group && <Text size="xs" muted>{`These buttons are for every repository below, not only for ${group.mine}. Press a repository to do it only there.`}</Text>}
      <News rows={rows} />
      <Section title="This workspace" rows={mine} hasCount={false} />
      <Section title={`Also on ${ownBranch}`} rows={mates} hasBranch={false} />
      <Section title={`Not on ${where}`} rows={others.filter(isListed)} />
      <Section title={`On ${where}`} rows={rows.filter((row) => row.isHome && isListed(row))} hasBranch={!home} />
      <Section title={lost.length < rows.length ? 'No main branch known' : 'Repositories'} rows={lost.filter(isListed)} />
      {away.length > 0 && <Text size="xs" muted>Not in this workspace: {away.join(', ')}.</Text>}
      {group && <WhyTogether group={group} />}
      {!group && found.group && <AlsoInGroup group={found.group} />}
    </Stack>
  )
}

// ---- One of them ---------------------------------------------------------------------------------

function BranchItem({ branch, row }: { branch: Branch; row: Repo }) {
  const { name, remote, at, isCurrent, where } = branch
  const about = where ? `Checked out in ${where}` : remote ? `Only on ${remote}` : ''
  return (
    <ListItem
      icon={isCurrent ? 'check' : 'branch'}
      current={isCurrent}
      disabled={isOff() || isCurrent || where !== null}
      onPress={() => act({ action: 'switch', isOne: true, sure: [], repos: [{ repo: row.repo, folder: row.folder, mark: row.mark, to: name, remote }] })}
    >
      <Stack gap="none">
        <Row justify="between" gap="sm">
          <Text size="sm">{name}</Text>
          {at && <Ago at={at} />}
        </Row>
        {about && <Text size="xs" muted>{about}</Text>}
      </Stack>
    </ListItem>
  )
}

function Branches({ row }: { row: Repo }) {
  const found = read(branches)
  if (!found) return <Skeleton lines={4} label="Looking for branches" />
  const text = read(search).trim().toLowerCase()
  const some = found.branches.filter(({ name }) => name.toLowerCase().includes(text))
  const more = some.length - MOST_SHOWN
  return (
    <Stack gap="xs">
      <Heading level={3}>Switch to another branch</Heading>
      {found.branches.length > 8 && <Input label="Find a branch" labelHidden type="search" placeholder="Find a branch" value={read(search)} onChange={(value) => set(search, value)} />}
      <List label="Branches">{some.slice(0, MOST_SHOWN).map((branch) => <BranchItem key={`${branch.remote ?? ''} ${branch.name}`} branch={branch} row={row} />)}</List>
      {!some.length && <Text size="xs" muted>No branch has that in its name. If it's new, fetch first.</Text>}
      {more > 0 && <Text size="xs" muted>{`And ${plural(more, 'more branch', 'more branches')}. Search to find ${more === 1 ? 'it' : 'them'}.`}</Text>}
      {found.more > 0 && <Text size="xs" muted>{`${plural(found.more, 'older branch isn\'t', 'older branches aren\'t')} in this list. Go there in a terminal.`}</Text>}
    </Stack>
  )
}

function OneRepo({ found, row }: { found: View; row: Repo }) {
  const { repo, branch, commit, home, isHome, follows, notes, pull, work, fetchedAt, whyNoPull, whyNoFetch, where, root } = row
  const { isTask } = found.repositories
  const isWaiting = isOff()
  const goToWork = (id: string) => {
    set(tab, 'changes')
    show({ id })
  }
  return (
    <Stack gap="md">
      <Row justify="between">
        <Button variant="ghost" size="sm" onPress={() => showRepo(null)}>← All repositories</Button>
        <Refresh found={found} />
      </Row>
      <Problems found={found} />
      <Stack gap="xs">
        <Row justify="between" gap="sm">
          <Heading level={2}>{repo}</Heading>
          {pull && <PullRequest pull={pull} />}
        </Row>
        {(branch ?? commit) && <Text size="sm">{`${branch ? `On ${branch}` : `At ${commit}`}${follows && follows !== `origin/${branch}` ? `, which follows ${follows}` : ''}`}</Text>}
        {where && <Text size="xs" muted>{`In ${where}, because it's on the same branch as this workspace`}</Text>}
        <Notes notes={notes} />
        {fetchedAt ? <Text size="xs" muted>Fetched <RelativeTime at={fetchedAt} muted /></Text> : !whyNoFetch && <Text size="xs" muted>Not fetched yet</Text>}
      </Stack>
      <Stack gap="xs">
        <Row gap="sm" wrap>
          <Button variant="solid" tone="accent" icon="download" disabled={isWaiting || whyNoPull !== ''} onPress={() => wish('pull', [row], true)}>Pull</Button>
          <Button variant="outline" disabled={isWaiting || whyNoFetch !== ''} onPress={() => wish('fetch', [row], true)}>Fetch</Button>
          {home && !isHome && <Button variant="outline" icon="branch" disabled={isWaiting} onPress={() => goHome([row], true)}>{`${isTask ? 'Back' : 'Switch'} to ${home}`}</Button>}
        </Row>
        {whyNoPull && <Text size="xs" muted>{whyNoPull}</Text>}
      </Stack>
      <News rows={[row]} only={repo} />
      {(work || root) && (
        <Row gap="sm" wrap>
          {work && <Button size="sm" variant="outline" icon="file-text" onPress={() => goToWork(work.id)}>See what changed</Button>}
          {root && <Button size="sm" variant="outline" onPress={() => goTo(root)}>Open workspace</Button>}
          {work?.title && <Text size="xs" muted>{`Part of “${work.title}”`}</Text>}
        </Row>
      )}
      <Branches row={row} />
    </Stack>
  )
}

export function Repositories({ found }: { found: View }) {
  const row = found.repositories.rows.find(({ repo }) => repo === read(openRepo))
  return row ? <OneRepo found={found} row={row} /> : <Everyone found={found} />
}
