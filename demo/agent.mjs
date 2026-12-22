// Talks to the agents' server, as an agent does.
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'

/** Starts the server from the manifest in the folder where an agent works, the way that Orca does it. */
export function startAgent(folder) {
  const { command, args } = JSON.parse(readFileSync(new URL('../orca-plugin.json', import.meta.url), 'utf8')).contributes.mcpServers[0]
  const child = spawn(command, args, { cwd: folder, stdio: ['pipe', 'pipe', 'inherit'] })
  return { child, ...talkTo(child.stdin, child.stdout) }
}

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
