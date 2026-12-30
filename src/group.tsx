// What the panel says about a group in Orca's sidebar: why its repositories are one project, or whether they are. The words
// come from view.mjs.
import { Button, Collapsible, Heading, List, ListItem, Row, Stack, Text } from 'orca'
import { isOff, sayTogether } from './live'
import type { Group } from './protocol'

/** Nobody can tell whether they belong together, or somebody said that they don't. */
export function Apart({ group: { mine, names, isAsked, why } }: { group: Group }) {
  return (
    <Stack gap="md">
      <Stack gap="xs">
        <Heading level={2}>{isAsked ? 'Do these belong together?' : 'Only one repository here'}</Heading>
        <Text size="sm" muted>{why}</Text>
      </Stack>
      {isAsked && <List label="Repositories in the group">{names.map((name) => <ListItem key={name} icon="branch" title={name} description={name === mine ? 'This workspace' : undefined} />)}</List>}
      <Stack gap="xs">
        <Row gap="sm" wrap>
          <Button variant={isAsked ? 'solid' : 'outline'} tone={isAsked ? 'accent' : 'neutral'} icon="layers" disabled={isOff()} onPress={() => sayTogether(true)}>Show them together</Button>
          {isAsked && <Button variant="outline" disabled={isOff()} onPress={() => sayTogether(false)}>Keep them apart</Button>}
        </Row>
        <Text size="xs" muted>{`Then you and your agents see the work in all ${names.length} from each of them. Nothing changes in Orca, and you can take it back in the Repositories tab.`}</Text>
      </Stack>
    </Stack>
  )
}

/** The same, for a repository that has others inside of it, so there's more to see here than the question. */
export function AlsoInGroup({ group }: { group: Group }) {
  return (
    <Collapsible title={`Also in a group with ${group.names.filter((name) => name !== group.mine).join(', ')}`}>
      <Apart group={group} />
    </Collapsible>
  )
}

export function WhyTogether({ group: { why } }: { group: Group }) {
  return (
    <Collapsible title="Why these belong together">
      <Stack gap="sm">
        <Text size="xs" muted>{why}</Text>
        <Text size="xs" muted>To add a repository or take one out, move it into the group in Orca's sidebar, or out of it.</Text>
        <Row gap="sm" wrap>
          <Button size="sm" variant="outline" tooltip="Each repository is on its own again, here and for agents that start from now on." disabled={isOff()} onPress={() => sayTogether(false)}>Keep them apart</Button>
        </Row>
      </Stack>
    </Collapsible>
  )
}
