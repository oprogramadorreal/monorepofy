// Small things that more than one tab of the panel shows.
import { Badge, Callout, IconButton, Link, read, RelativeTime, Row, Text } from 'orca'
import { isRefreshing, problem, refresh } from './live'
import type { Note, Pull, View } from './protocol'

export const plural = (count: number, one: string, many = `${one}s`) => `${count.toLocaleString('en-US')} ${count === 1 ? one : many}`

/** As small as the words around it. On its own, Orca draws a time larger. */
export const Ago = ({ at }: { at: number }) => <Text size="xs" muted><RelativeTime at={at} muted /></Text>

export function Notes({ notes }: { notes: Note[] }) {
  if (!notes.length) return null
  return (
    <Row gap="sm" wrap>
      {notes.map(({ tone, text }) => <Text key={text} size="xs" tone={tone} muted={tone === 'neutral'}>{text}</Text>)}
    </Row>
  )
}

export function PullRequest({ pull }: { pull: Pull }) {
  return (
    <Row gap="xs">
      <Link href={pull.url}>#{pull.number}</Link>
      <Badge tone={pull.tone}>{pull.label}</Badge>
    </Row>
  )
}

export function Refresh({ found }: { found: View }) {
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

export function Problems({ found }: { found: View }) {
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
