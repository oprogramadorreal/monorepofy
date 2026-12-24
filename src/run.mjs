// Runs other programs. Nothing else in the plugin starts a process.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, isAbsolute, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

/** Lets only so many things happen at once. The others wait for their turn. */
export function atMost(most) {
  let running = 0
  const waiting = []
  return async (work) => {
    if (running >= most) await new Promise((resolve) => waiting.push(resolve))
    running++
    try {
      return await work()
    } finally {
      running--
      waiting.shift()?.()
    }
  }
}

/** A folder can hold hundreds of repositories, and a computer only so many processes. */
const inTurn = atMost(12)

/**
 * What this process was started with must not decide which repository Git looks at, how it reads a question, or what an
 * answer looks like. There are many of these names and every Git can bring new ones, so none of them stays except the
 * ones that say where Git and the person's own settings are.
 */
const LEFT_OUT = /^GIT_(?!(EXEC_PATH|CONFIG_(GLOBAL|SYSTEM|NOSYSTEM|COUNT|KEY_\d+|VALUE_\d+))$)|^(CLICOLOR_FORCE|GH_FORCE_TTY)$/i
/** These say how the person reaches a server, and Git needs that to get something from there. */
const WAY_TO_SERVERS = /^GIT_(ASKPASS|SSH|SSH_COMMAND|SSH_VARIANT|SSL_\w+|HTTP_\w+|PROXY_\w+|LFS_\w+)$/i

const inherited = (isKept = () => false) => Object.fromEntries(Object.entries(process.env).filter(([name]) => isKept(name) || !LEFT_OUT.test(name)))

/** No prompts, nothing written to a repository, and nothing fetched behind anyone's back. */
const toLook = () => ({ ...inherited(), GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0', GH_PROMPT_DISABLED: '1', LC_ALL: 'C' })

/**
 * As in a terminal, except that nothing asks for a password: nobody could tell which of many repositories that's for.
 * It's the same as for Orca's own buttons, so what works there works here. Hooks run in this too, and some need UTF-8.
 */
function toAct(settings) {
  const own = inherited((name) => WAY_TO_SERVERS.test(name))
  const first = Number(own.GIT_CONFIG_COUNT) || 0
  const added = Object.entries(settings).flatMap(([name, value], index) => [[`GIT_CONFIG_KEY_${first + index}`, name], [`GIT_CONFIG_VALUE_${first + index}`, value]])
  return {
    GIT_ASKPASS: '', SSH_ASKPASS: '', ...own, ...Object.fromEntries(added), GIT_CONFIG_COUNT: String(first + added.length / 2),
    GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', LANGUAGE: 'en', LC_ALL: 'en_US.UTF-8'
  }
}

/** Where these programs usually are, for when Orca wasn't started from a terminal and doesn't know. */
const USUAL_PLACES = process.platform === 'win32'
  ? [process.env.ProgramFiles, process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Programs')]
      .filter(Boolean)
      .flatMap((folder) => [join(folder, 'Git', 'cmd'), join(folder, 'GitHub CLI'), join(folder, 'Git', 'usr', 'bin')])
  : ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/home/linuxbrew/.linuxbrew/bin', join(homedir(), '.local/bin')]

const found = new Map()

/**
 * The whole path of a program. Windows would otherwise look in the repository first, and run a git.exe
 * that somebody put there.
 */
function pathOf(name) {
  if (isAbsolute(name)) return name
  if (!found.has(name)) {
    const file = process.platform === 'win32' ? `${name}.exe` : name
    const folders = [...(process.env.PATH ?? '').split(delimiter), ...USUAL_PLACES]
    const path = folders.filter((folder) => isAbsolute(folder)).map((folder) => join(folder, file)).find((candidate) => existsSync(candidate))
    // Not remembering a missing one means that it works as soon as somebody installs it.
    if (!path) return null
    found.set(name, path)
  }
  return found.get(name)
}

/** @returns {Promise<{ error: (Error & { code?: number | string, killed?: boolean }) | null, stdout: string, stderr: string }>} */
function start(name, args, { cwd, env, input = '', timeoutMs }) {
  const program = pathOf(name)
  if (!program) return Promise.resolve({ error: Object.assign(new Error(`Can't find ${name}.`), { code: 'ENOENT' }), stdout: '', stderr: '' })
  return new Promise((resolve) => {
    const options = { cwd, encoding: 'utf8', env, maxBuffer: 64 * 1024 * 1024, timeout: timeoutMs, windowsHide: true }
    const child = execFile(program, args, options, (error, stdout, stderr) => resolve({ error, stdout, stderr }))
    // A program that ends without reading its input isn't a problem of its own.
    child.stdin?.on('error', () => {})
    child.stdin?.end(input)
  })
}

/**
 * Runs a program that only looks, and says how it ended instead of failing. The error's code is ENOENT when the program
 * isn't there.
 */
export const run = (name, args, { cwd, input, timeoutMs = 60_000 }) => inTurn(() => start(name, args, { cwd, env: toLook(), input, timeoutMs }))

/** Long enough for a large repository and a slow line. */
const LONGEST_MS = 10 * 60_000

/**
 * Runs Git to change something, with everything that the person set and with their hooks. Only actions.mjs does this.
 * @param {string[]} args
 * @param {{ cwd: string, settings?: Record<string, string>, more?: Record<string, string>, canStop?: boolean }} how These
 *   `settings` win over the ones in files, and `more` is for the environment. Git gets the time that it needs, and only
 *   with `canStop`, somebody ends it when that's too much. Otherwise this only stops waiting, and the error's code is
 *   STILL_RUNNING: in the middle of writing files, it's better to leave it alone.
 */
export function act(args, { cwd, settings = {}, more = {}, canStop = false }) {
  const ended = start('git', args, { cwd, env: { ...toAct(settings), ...more }, timeoutMs: canStop ? LONGEST_MS : 0 })
  const tooLong = { error: Object.assign(new Error('Git is still running.'), { code: 'STILL_RUNNING' }), stdout: '', stderr: '' }
  return canStop ? ended : Promise.race([ended, sleep(LONGEST_MS, tooLong, { ref: false })])
}
