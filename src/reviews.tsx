// The third tab of the panel: what others ask the person to review, one change at a time, and the button that has an agent
// do it. The words come from requests.mjs. It's the same in every workspace.
import {
  Box, Button, Callout, Checkbox, EmptyState, Heading, IconButton, Link, read, RelativeTime, Row, Select, Skeleton, Stack, Text
} from 'orca'
import {
  agentProblem, agents, choose, chooseAgent, chooseEffort, chosenAgent, efforts, isChoosing, isRefreshing, leaveOut, leftOut, refresh,
  problem, reviewer, reviews, startReview
} from './live'
import { Ago, Notes, plural } from './pieces'
import type { Request, Reviews as All, Waiting } from './protocol'

const AS_USUAL = 'as-usual'

/** What the button does, before somebody presses it, because it isn't free. */
const WHAT_HAPPENS = 'Gets the newest commits, then opens the agent in a new tab with its usual permissions. It reads all of this and tells you what it finds. It posts nothing until you say so.'

// ---- Who reviews ---------------------------------------------------------------------------------

function Choosing() {
  const all = read(agents) ?? []
  const [agent, can, { effort }] = [chosenAgent(), read(efforts), read(reviewer)]
  const model = can?.model
  return (
    <Box border radius="md" padding="sm" gap="sm">
      <Select label="Agent" placeholder="Choose one" value={agent?.id} options={all.map(({ id, name }) => ({ value: id, label: name }))} onChange={chooseAgent} />
      {agent && !can && <Skeleton lines={1} label={`Asking ${agent.name} what it can do`} />}
      {agent && can && (
        <Select
          label="Effort"
          value={effort?.id ?? AS_USUAL}
          options={[{ value: AS_USUAL, label: 'As usual' }, ...can.efforts.map(({ id, name }) => ({ value: id, label: name }))]}
          onChange={(value) => chooseEffort(value === AS_USUAL ? null : value)}
        />
      )}
      {agent && can && (
        <Text size="xs" muted>
          {model && can.efforts.length ? `With ${model.name}, the model that ${agent.name} is set to. More effort takes longer and costs more.` : `Orca doesn't say how hard ${agent.name} can think, so it's as usual.`}
        </Text>
      )}
      <Row><Button size="sm" variant="outline" onPress={() => choose(false)}>Done</Button></Row>
    </Box>
  )
}

function Who() {
  if (read(agentProblem)) {
    return (
      <Callout tone="warning">
        <Stack gap="sm">
          <Text size="xs">{read(agentProblem)}</Text>
          <Row><Button size="sm" variant="outline" onPress={() => choose(true)}>Try again</Button></Row>
        </Stack>
      </Callout>
    )
  }
  if (!read(agents)) return null
  if (read(isChoosing)) return <Choosing />
  const agent = chosenAgent()
  const { effort } = read(reviewer)
  return (
    <Row justify="between" gap="sm">
      <Text size="xs" muted>{agent ? `${agent.name} reviews, with ${effort ? `the effort “${effort.name}”` : 'its usual effort'}` : read(reviewer).agent ? "The agent that you chose isn't there anymore" : 'No agent chosen yet'}</Text>
      <Button size="sm" variant="ghost" onPress={() => choose(true)}>{agent ? 'Change' : 'Choose'}</Button>
    </Row>
  )
}

// ---- One change ----------------------------------------------------------------------------------

function PullRequest({ pull, of, canLeaveOut, isOff }: { pull: Waiting; of: string; canLeaveOut: boolean; isOff: boolean }) {
  const name = `${pull.step ? `${pull.step}. ` : ''}${pull.repo}`
  return (
    <Stack gap="none">
      <Row justify="between" gap="sm">
        {canLeaveOut && pull.isReadable
          ? <Checkbox label={name} checked={!read(leftOut).includes(pull.key)} disabled={isOff} onChange={(isIn) => leaveOut(pull.key, !isIn)} />
          : <Text size="sm" muted={!pull.isReadable}>{name}</Text>}
        <Link href={pull.url}>{`#${pull.number}`}</Link>
      </Row>
      {pull.title !== of && <Text size="xs">{pull.title}</Text>}
      <Text size="xs" muted>{pull.size}</Text>
      <Notes notes={pull.notes} />
    </Stack>
  )
}

function Start({ request }: { request: Request }) {
  const { pulls, review } = request
  const agent = chosenAgent()
  const isStarting = review.state === 'starting'
  const count = pulls.filter(({ key, isReadable }) => isReadable && !read(leftOut).includes(key)).length
  if (!read(agents)) return null
  if (!agent) return <Row><Button variant="solid" tone="accent" icon="agent" onPress={() => choose(true)}>Choose an agent</Button></Row>
  const words = isStarting ? review.doing : `${review.state === 'open' ? 'Review again' : 'Review'} with ${agent.name}`
  const isDone = review.state === 'open' && !review.news
  return (
    <Row gap="sm" wrap>
      <Button variant={isDone ? 'outline' : 'solid'} tone={isDone ? 'neutral' : 'accent'} icon="agent" tooltip={WHAT_HAPPENS} disabled={isStarting || !count} onPress={() => startReview(request)}>{words}</Button>
      {count > 0 && count < pulls.length && <Text size="xs" muted>{`${count} of ${plural(pulls.length, 'pull request')}`}</Text>}
    </Row>
  )
}

function Change({ request }: { request: Request }) {
  const { title, who, at, way, reason, also, place, pulls, review } = request
  return (
    <Box border radius="md" padding="sm" gap="sm">
      <Stack gap="xs">
        <Text weight="semibold">{title}</Text>
        <Row gap="sm" wrap>
          <Text size="xs" muted>{who}</Text>
          <Ago at={at} />
        </Row>
        {way && <Text size="xs" muted>{way}</Text>}
      </Stack>
      <Stack gap="sm">
        {pulls.map((pull) => <PullRequest key={pull.key} pull={pull} of={title} canLeaveOut={pulls.length > 1} isOff={review.state === 'starting'} />)}
      </Stack>
      {reason && <Text size="xs" muted>{reason}</Text>}
      {also && <Text size="xs" muted>{also}</Text>}
      {review.at !== null && review.state !== 'starting' && (
        <Text size="xs" tone={review.news ? 'accent' : 'neutral'} muted={!review.news}>
          {`${review.agent} started a review `}<RelativeTime at={review.at} />{review.news ? `. ${review.news}` : ''}
        </Text>
      )}
      {review.problem && <Text size="xs" tone="danger">{review.problem}</Text>}
      {place && <Start request={request} />}
      {place && !place.isHere && <Text size="xs" muted>{`The agent opens in ${place.name}, where these repositories are.`}</Text>}
    </Box>
  )
}

// ---- All of them ---------------------------------------------------------------------------------

function Header({ all }: { all: All }) {
  return (
    <Row justify="between">
      <Stack gap="none">
        <Heading level={2}>Waiting for your review</Heading>
        {all.login && <Text size="xs" muted>{`${all.login} on GitHub`}</Text>}
      </Stack>
      <Row gap="xs">
        {all.at && <Ago at={all.at} />}
        <IconButton icon="refresh" label="Look again" size="sm" disabled={read(isRefreshing)} onPress={refresh} />
      </Row>
    </Row>
  )
}

export function Reviews() {
  const all = read(reviews)
  if (!all || (!all.isKnown && !all.problem)) return <Skeleton lines={4} label="Asking GitHub what waits for you" />
  const [here, away] = [all.changes.filter(({ place }) => place), all.changes.filter(({ place }) => !place)]
  return (
    <Stack gap="md">
      <Header all={all} />
      {read(problem) && <Callout tone="danger">{read(problem)}</Callout>}
      {all.problem && (
        <Callout tone="warning" title={all.isKnown ? 'This can be out of date' : "Nobody knows what waits for you"}>
          <Text size="xs">{all.problem}</Text>
        </Callout>
      )}
      {all.isKnown && !all.changes.length && <EmptyState icon="check" title="Nothing waits for you" description="When somebody asks for your review on GitHub, or assigns you their pull request, it's here, and Orca tells you." />}
      {here.length > 0 && <Who />}
      {here.map((request) => <Change key={request.id} request={request} />)}
      {away.length > 0 && (
        <Stack gap="sm">
          <Stack gap="none">
            <Heading level={3}>Not in Orca</Heading>
            <Text size="xs" muted>An agent can only review these once their repositories are in one of your projects.</Text>
          </Stack>
          {away.map((request) => <Change key={request.id} request={request} />)}
        </Stack>
      )}
      {all.more > 0 && <Text size="xs" muted>{`${plural(all.more, 'more pull request')} on GitHub.`}</Text>}
    </Stack>
  )
}
