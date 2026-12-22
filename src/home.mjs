// The plugin's own folder, ~/.monorepofy. What it keeps there: the file that starts the server for
// agents, and which files someone has already looked at.
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'

export const homeFolder = () => join(homedir(), '.monorepofy')

/** Writes to a new file and swaps it in, so nobody ever reads half a file. */
export async function replaceFile(file, text) {
  mkdirSync(dirname(file), { recursive: true })
  const next = `${file}.${process.pid}`
  try {
    writeFileSync(next, text)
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

/**
 * Orca's manifest can't name a file of the plugin, only one that's in the same place on every computer.
 * So this puts a file there that starts the real one, wherever Orca keeps the plugin now.
 */
export async function installServer(server = new URL('./mcp.mjs', import.meta.url)) {
  const file = join(homeFolder(), 'mcp.mjs')
  const text = `// Written by the Monorepofy plugin for Orca each time it starts. It's gone for good once you delete it and the plugin.\nimport ${JSON.stringify(server.href)}\n`
  // The panel watches this one for what agents write.
  mkdirSync(join(homeFolder(), 'changes'), { recursive: true })
  if (readIfThere(file) !== text) await replaceFile(file, text)
  return pathToFileURL(file).href
}
