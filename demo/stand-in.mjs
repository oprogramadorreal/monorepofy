// Stands in for an agent in one of Orca's terminals. It writes the folder where it starts and everything that it's asked
// into a file, and does nothing else. On Windows, Orca can start it with the question. Otherwise Orca types that once the
// agent looks ready: with its name in the title, and somewhere to type.
import { spawn } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

const [file, title, real, ...given] = process.argv.slice(2)
if (real && ['app-server', '--version', '--help', 'login', 'features'].some((word) => given.includes(word))) {
  // Before Orca opens Codex, it asks which models there are and how hard they can think. Only the real one knows. It says that
  // without a sign-in too, but then Orca doesn't take it. So this one says that there is one. Everything that the real one says
  // goes through here: when both of them write to Orca themselves, a long answer gets lost on macOS.
  const codex = spawn(process.execPath, [real, ...given], { stdio: ['pipe', 'pipe', 'inherit'] })
  codex.stdout.on('data', (said) => process.stdout.write(said))
  codex.on('close', (code) => {
    process.exitCode = code ?? 1
    process.stdin.destroy()
  })
  codex.stdin.on('error', () => {})
  createInterface({ input: process.stdin }).on('line', (line) => {
    const { id, method } = JSON.parse(line)
    if (method === 'account/read') process.stdout.write(`${JSON.stringify({ id, result: { account: { type: 'apiKey' }, requiresOpenaiAuth: true } })}\n`)
    else codex.stdin.write(`${line}\n`)
  }).on('close', () => codex.stdin.end())
} else {
  appendFileSync(file, [process.cwd(), ...given, ''].join('\n'))
  process.stdin.setRawMode(true).setEncoding('utf8').on('data', (typed) => {
    appendFileSync(file, typed)
    process.stdout.write(typed.replace(/\r\n?|\n/g, '\r\n'))
  })
  process.stdout.write(`\x1b]0;${title}\x07\x1b[?2004h❯ ${given.find((text) => text.includes('\n'))?.replaceAll('\n', '\r\n') ?? ''}`)
}
