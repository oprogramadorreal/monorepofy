// Stands in for Claude Code in one of Orca's terminals. It writes the folder where it starts and everything that it's asked
// into a file, and does nothing else. On Windows, Orca can start it with the question. Otherwise Orca types that once the
// agent looks ready: with its name in the title, and somewhere to type.
import { appendFileSync } from 'node:fs'

const [file, ...given] = process.argv.slice(2)
appendFileSync(file, [process.cwd(), ...given, ''].join('\n'))
process.stdin.setRawMode(true).setEncoding('utf8').on('data', (typed) => {
  appendFileSync(file, typed)
  process.stdout.write(typed.replace(/\r\n?|\n/g, '\r\n'))
})
process.stdout.write(`\x1b]0;✳ Claude Code\x07\x1b[?2004h❯ ${given.find((text) => text.includes('\n'))?.replaceAll('\n', '\r\n') ?? ''}`)
