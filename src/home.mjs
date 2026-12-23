// The plugin's own folder, ~/.monorepofy. What it keeps there: the file that starts the server for
// agents, and which files someone has already looked at.
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

export const homeFolder = () => join(homedir(), '.monorepofy')

/** The last write to each file. The next one waits for it, so the newest text is what stays. */
const writes = new Map()

/** Writes to a new file and swaps it in, so nobody ever reads half a file. */
export function replaceFile(file, text) {
  const write = (writes.get(file) ?? Promise.resolve()).catch(() => {}).then(() => swapIn(file, text))
  writes.set(file, write)
  return write
}

async function swapIn(file, text) {
  mkdirSync(dirname(file), { recursive: true })
  const next = `${file}.${process.pid}`
  try {
    // When there's a link with that name, this must not write to where it leads.
    rmSync(next, { force: true })
    writeFileSync(next, text, { flag: 'wx' })
    for (let triesLeft = 20; ; triesLeft--) {
      try {
        return renameSync(next, file)
      } catch (error) {
        // Windows refuses in the instant that somebody else reads it.
        if (!triesLeft) throw error
        await sleep(25)
      }
    }
  } catch (error) {
    rmSync(next, { force: true })
    throw error
  }
}

/** What a file says, or null when it isn't there. */
export function readIfThere(file) {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return null
  }
}

/** What starts the server. It has to manage without the plugin, which can be somewhere else after an update. */
const starter = (server) => `// Written by the Monorepofy plugin for Orca each time it runs. It's gone for good once you delete it and the plugin.
import { existsSync, readFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'

let server = new URL(${JSON.stringify(server.href)})
// When it isn't there anymore, the plugin says where it is now as soon as it runs again.
for (let tries = 40; tries && !existsSync(server); tries--) {
  await sleep(250)
  try {
    server = new URL(readFileSync(new URL(import.meta.url), 'utf8').match(/"(file:.+)"/)[1])
  } catch {}
}
await import(server)
`

/**
 * Orca's manifest can't name a file of the plugin, only one that's in the same place on every computer.
 * So this puts a file there that starts the real one, wherever Orca keeps the plugin now.
 */
export async function installServer(server = new URL('./mcp.mjs', import.meta.url)) {
  const file = join(homeFolder(), 'mcp.mjs')
  const text = starter(server)
  // The panel watches this one for what agents write.
  mkdirSync(join(homeFolder(), 'changes'), { recursive: true })
  if (readIfThere(file) !== text) await replaceFile(file, text)
}
