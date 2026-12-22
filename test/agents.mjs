// Talks to the agents' server, as an agent does.
import { PassThrough } from 'node:stream'
import { serve } from '../src/server.mjs'
import { gitHub } from './helpers.mjs'

export function talkTo(input, output) {
  const waiting = new Map()
  let rest = ''
  let lastId = 0
  output.on('data', (chunk) => {
    rest += chunk
    for (let end; (end = rest.indexOf('\n')) >= 0; rest = rest.slice(end + 1)) {
      const message = JSON.parse(rest.slice(0, end))
      waiting.get(message.id)?.(message)
    }
  })
  const send = (method, params) => new Promise((resolve) => {
    waiting.set(++lastId, resolve)
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: lastId, method, params })}\n`)
  })
  const call = async (name, args) => {
    const { result } = await send('tools/call', { name, arguments: args })
    return result.isError ? { error: result.content[0].text } : result.content[0].text
  }
  return { send, call, waiting }
}

/** A server in this process, where GitHub has these pull requests. */
export function startServer(folder, pulls = {}, { visibility } = {}) {
  const [input, output] = [new PassThrough(), new PassThrough()]
  serve({ input, output, folder, others: { ask: gitHub(pulls, { visibility }), projects: async () => [], runs: async () => [] } })
  return { ...talkTo(input, output), input }
}
