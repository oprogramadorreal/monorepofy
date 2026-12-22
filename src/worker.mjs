import { installServer } from './home.mjs'

export default async function activate(orca) {
  orca.commands.register('open', () => 'Soon')
  await installServer()
}
