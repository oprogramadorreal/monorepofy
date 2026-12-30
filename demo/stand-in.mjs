// Stands in for an agent in one of Orca's terminals. It writes the folder where it starts and everything that it's asked
// into a file, and does nothing else. On Windows, Orca can start it with the question. Otherwise Orca types that once the
// agent looks ready: with its name in the title, and somewhere to type.
import { spawn } from 'node:child_process'
import { appendFileSync } from 'node:fs'

const [file, title, real, ...given] = process.argv.slice(2)
if (real && ['app-server', '--version', 'login', 'features'].some((word) => given.includes(word))) {
  // Which models there are and how hard they can think, Orca asks before that. Only the real one knows, also without a sign-in.
  spawn(process.execPath, [real, ...given], { stdio: 'inherit' }).on('exit', (code) => process.exit(code ?? 1))
} else {
  appendFileSync(file, [process.cwd(), ...given, ''].join('\n'))
  process.stdin.setRawMode(true).setEncoding('utf8').on('data', (typed) => {
    appendFileSync(file, typed)
    process.stdout.write(typed.replace(/\r\n?|\n/g, '\r\n'))
  })
  process.stdout.write(`\x1b]0;${title}\x07\x1b[?2004h❯ ${given.find((text) => text.includes('\n'))?.replaceAll('\n', '\r\n') ?? ''}`)
}
