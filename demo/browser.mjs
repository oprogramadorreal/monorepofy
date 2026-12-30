// Drives the Chrome or Edge on this computer, for what only a real browser can tell. It needs no
// packages: a browser started like this listens on a port, and Node can talk to it.
import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

const { PROGRAMFILES, 'PROGRAMFILES(X86)': PROGRAMFILES_X86, LOCALAPPDATA } = process.env
const PLACES = {
  win32: [PROGRAMFILES, PROGRAMFILES_X86, LOCALAPPDATA].filter(Boolean).flatMap((root) => [join(root, 'Google/Chrome/Application/chrome.exe'), join(root, 'Microsoft/Edge/Application/msedge.exe')]),
  darwin: ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'],
  linux: ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/microsoft-edge']
}
const program = PLACES[process.platform]?.find((path) => existsSync(path))

/** Older versions of Node can't talk to it. */
export const hasBrowser = Boolean(program && globalThis.WebSocket)

const FLAGS = ['--headless=new', '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-component-update', '--disable-sync', '--disable-extensions', '--hide-scrollbars']

/** @param {string} profile An empty folder, so it has nothing to do with the person's own browser. */
export async function openBrowser(profile) {
  // The tests have a home folder of their own, and Chrome doesn't start right without the real one.
  const { homedir } = userInfo()
  const child = spawn(program, [...FLAGS, `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore', env: { ...process.env, HOME: homedir, USERPROFILE: homedir, NODE_OPTIONS: '' } })
  const ended = new Promise((resolve) => child.once('exit', resolve))
  try {
    return await connect(profile, ended)
  } catch (error) {
    child.kill()
    throw error
  }
}

async function connect(profile, ended) {
  const portFile = join(profile, 'DevToolsActivePort')
  await until(() => existsSync(portFile) && readFileSync(portFile, 'utf8').includes('\n'), 'the browser to start')
  const { send, ...page } = await connectTo(readFileSync(portFile, 'utf8').split('\n')[0])
  return {
    ...page,
    open: (url) => send('Page.navigate', { url }),
    size: (width, height, scale = 1) => send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile: false }),
    press: async (key) => {
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key, text: key })
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key })
    },
    picture: async () => Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'),
    async close() {
      await send('Browser.close').catch(() => {})
      await ended
    }
  }
}

/**
 * A page of a program that listens on this port: a browser, or one with a browser inside. It's the first
 * one, unless somebody says which.
 */
export async function connectTo(port, isIt = ({ type }) => type === 'page') {
  const { webSocketDebuggerUrl } = await until(async () => (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(isIt), 'the page')
  const socket = new WebSocket(webSocketDebuggerUrl)
  await new Promise((resolve, reject) => Object.assign(socket, { onopen: resolve, onerror: reject }))

  let last = 0
  const waiting = new Map()
  /** What went wrong on the page without anybody catching it. */
  const errors = []
  socket.onmessage = ({ data }) => {
    const { id, result, error, method, params } = JSON.parse(data)
    if (method === 'Runtime.exceptionThrown') errors.push(params.exceptionDetails.exception?.description ?? params.exceptionDetails.text)
    if (method === 'Log.entryAdded' && params.entry.level === 'error') errors.push(`${params.entry.text} ${params.entry.url ?? ''}`)
    if (error) waiting.get(id)?.reject(new Error(error.message))
    else waiting.get(id)?.resolve(result)
    waiting.delete(id)
  }
  socket.onclose = () => {
    for (const { reject } of waiting.values()) reject(new Error('The browser is gone'))
  }
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    waiting.set(++last, { resolve, reject })
    socket.send(JSON.stringify({ id: last, method, params }))
  })
  await Promise.all([send('Runtime.enable'), send('Log.enable'), send('Page.enable')])

  /** Runs a function in the page and gives back what it answers. */
  async function run(work, ...values) {
    const { result, exceptionDetails } = await send('Runtime.evaluate', { expression: `(${work})(...${JSON.stringify(values)})`, awaitPromise: true, returnByValue: true })
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text)
    return result.value
  }
  /** Asks again until the answer is yes. While a page loads, there are moments when nobody can answer. */
  const waitFor = (work, ...values) => until(() => run(work, ...values).catch((error) => {
    if (!/execution context|navigated/i.test(error.message)) throw error
  }), work)
  return { send, run, errors, waitFor, close: () => socket.close() }
}

/** The questions that Orca asks somebody new would be in front of everything. `orca` is its window, see `connectTo`. */
export const skipWelcome = (orca) => orca.run(async () => {
  const detail = await window.api.onboarding.update({ closedAt: Date.now(), outcome: 'dismissed', checklist: { dismissed: true } })
  window.dispatchEvent(new CustomEvent('orca:onboarding-reopened', { detail }))
})

async function until(isTrue, what) {
  for (const end = Date.now() + 20_000; Date.now() < end; await sleep(50)) {
    const found = await isTrue()
    if (found) return found
  }
  throw new Error(`Waited too long for ${what}`)
}
