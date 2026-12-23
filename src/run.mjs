// Runs other programs. Nothing else in the plugin starts a process.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, isAbsolute, join } from 'node:path'

/** A folder can hold hundreds of repositories, and a computer only so many processes. */
const AT_ONCE = 12
let running = 0
const waiting = []

/**
 * What this process was started with must not decide which repository Git looks at, how it reads a question, or what an
 * answer looks like. There are many of these names and every Git can bring new ones, so none of them stays except the
 * ones that say where Git and the person's own settings are.
 */
const LEFT_OUT = /^GIT_(?!(EXEC_PATH|CONFIG_(GLOBAL|SYSTEM|NOSYSTEM|COUNT|KEY_\d+|VALUE_\d+))$)|^(CLICOLOR_FORCE|GH_FORCE_TTY)$/i

/** No prompts, nothing written to a repository, and nothing fetched behind anyone's back. */
const environment = () => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !LEFT_OUT.test(name))),
  GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0', GH_PROMPT_DISABLED: '1', LC_ALL: 'C'
})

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

/**
 * Runs a program and says how it ended instead of failing. The error's code is ENOENT when the program
 * isn't there.
 * @returns {Promise<{ error: (Error & { code?: number | string, killed?: boolean }) | null, stdout: string, stderr: string }>}
 */
export async function run(name, args, { cwd, input = '', timeoutMs = 60_000 }) {
  const program = pathOf(name)
  if (!program) return { error: Object.assign(new Error(`Can't find ${name}.`), { code: 'ENOENT' }), stdout: '', stderr: '' }
  if (running >= AT_ONCE) await new Promise((resolve) => waiting.push(resolve))
  running++
  try {
    return await new Promise((resolve) => {
      const options = { cwd, encoding: 'utf8', env: environment(), maxBuffer: 64 * 1024 * 1024, timeout: timeoutMs, windowsHide: true }
      const child = execFile(program, args, options, (error, stdout, stderr) => resolve({ error, stdout, stderr }))
      // A program that ends without reading its input isn't a problem of its own.
      child.stdin?.on('error', () => {})
      child.stdin?.end(input)
    })
  } finally {
    running--
    waiting.shift()?.()
  }
}
