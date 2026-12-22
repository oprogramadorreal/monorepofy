// A first version, only to see that Orca starts it.
import { createInterface } from 'node:readline'
const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line)
  if (method === 'initialize') send({ id, result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'monorepofy', version: '0.1.0' }, instructions: `Started in ${process.cwd()}` } })
  else if (method === 'tools/list') send({ id, result: { tools: [] } })
  else if (id !== undefined) send({ id, result: {} })
})
