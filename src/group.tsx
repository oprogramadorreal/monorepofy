// What the panel says about a group in Orca's sidebar: whether its repositories are one project, why, and the button for the
// other answer. The words come from view.mjs.
import { Button, Collapsible, Heading, List, ListItem, Row, Stack, Text, type OrcaNode } from 'orca'
import { isOff, sayTogether } from './live'
import { Refresh } from './pieces'
import type { Group, View } from './protocol'

/** Nobody can tell whether they belong together, or somebody said that they don't. Then there's one repository here, or there are others inside of it. */
export function Apart({ group: { mine, names, isAsked, why }, hasOthers = false }: { group: Group; hasOthers?: boolean }) {
  return (
    <Stack gap="md">
      <Stack gap="xs">
        {(isAsked || !hasOthers) && <Heading level={2}>{isAsked ? 'Do these belong together?' : 'Only one repository here'}</Heading>}
        <Text size="sm" muted>{why}</Text>
      </Stack>
      {isAsked && <List label="Repositories in the group">{names.map((name) => <ListItem key={name} icon="branch" title={name} description={name === mine ? 'This workspace' : undefined} />)}</List>}
      <Stack gap="xs">
        <Row gap="sm" wrap>
          <Button variant={isAsked ? 'solid' : 'outline'} tone={isAsked ? 'accent' : 'neutral'} icon="layers" disabled={isOff()} onPress={() => sayTogether(true)}>Show them together</Button>
          {isAsked && <Button variant="outline" disabled={isOff()} onPress={() => sayTogether(false)}>Keep them separate</Button>}
        </Row>
        <Text size="xs" muted>{`Then you and your agents see the work in all ${names.length} from each of them. Nothing changes in Orca, and you can take it back at the top of this panel.`}</Text>
      </Stack>
    </Stack>
  )
}

/** The same, for a repository that has others inside of it, so there's more to see here than the question. */
export function AlsoInGroup({ group }: { group: Group }) {
  return (
    <Collapsible title={`Also in a group with ${group.names.filter((name) => name !== group.mine).join(', ')}`}>
      <Apart group={group} hasOthers />
    </Collapsible>
  )
}

/** What somebody can still say instead. */
function Other({ group: { isTogether, mine, names } }: { group: Group }) {
  const others = names.filter((name) => name !== mine)
  return isTogether ? (
    <Button size="xs" variant="outline" tooltip="Each one without the others again, here and for agents that start from now on." disabled={isOff()} onPress={() => sayTogether(false)}>Show separately</Button>
  ) : (
    <Button size="xs" variant="outline" tooltip={`Together with ${others.join(', ')}, here and for your agents.`} disabled={isOff()} onPress={() => sayTogether(true)}>Show with its group</Button>
  )
}

/** What the first two tabs start with. In a group, what somebody chose is as easy to take back there as it was to choose. */
export function Top({ found, children }: { found: View; children: OrcaNode }) {
  const { project, group } = found
  const about = <Text size="xs" muted>{children}</Text>
  return (
    <Stack gap="xs">
      <Row justify="between">
        <Stack gap="none">
          <Heading level={2}>{project.name}</Heading>
          {!group && about}
        </Stack>
        <Refresh found={found} />
      </Row>
      {group && <Row justify="between" gap="sm" wrap>{about}<Other group={group} /></Row>}
    </Stack>
  )
}

export function WhyTogether({ group: { why } }: { group: Group }) {
  return (
    <Collapsible title="Why these belong together">
      <Stack gap="sm">
        <Text size="xs" muted>{why}</Text>
        <Text size="xs" muted>To add a repository or take one out, move it into the group in Orca's sidebar, or out of it.</Text>
      </Stack>
    </Collapsible>
  )
}
