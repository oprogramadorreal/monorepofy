// The review page with the real worker behind it, on made-up work, without Orca. To look at it, run
// `node demo/serve.mjs` and open the address. The page's own test and the README's pictures use it too.
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { buildShop } from './shop.mjs'

const source = new URL('../src/', import.meta.url)

// ---- What's going on in the shop -----------------------------------------------------------------

const TITLE = 'Let customers order the same things again'

/** What the agent said about its change. */
const described = {
  title: TITLE,
  why: 'Half of our customers buy the same things every month, and today they have to find each one again.',
  repositories: [
    { name: 'shared', what: 'Says what it takes to order again' },
    { name: 'api', what: 'Puts an old order in the cart', after: ['shared'] },
    { name: 'web', what: 'Shows the button next to each past order', after: ['api'] },
    { name: 'docs', what: 'Explains the new route', after: ['api'] }
  ]
}

/** What GitHub says. */
function pullsOf({ heads, base }) {
  const pull = (name, number, more) => ({
    number, title: `Order again: ${name}`, url: `https://github.com/shop/${name}/pull/${number}`, state: 'open', checks: { state: 'passed', failed: [] }, review: 'none',
    hasConflicts: false, canMerge: 'yes', into: 'main', baseHead: base[name], branch: 'reorder', head: heads[name], from: `shop/${name}`, isOwn: true, added: 1, removed: 0, files: 1, endedAt: null, updatedAt: Date.now(), ...more
  })
  return {
    'shop/shared': [pull('shared', 41, { review: 'approved' })],
    'shop/api': [pull('api', 187, { checks: { state: 'running', failed: [] } })],
    'shop/web': [pull('web', 266, { state: 'draft', checks: { state: 'failed', failed: [{ name: 'e2e' }] } })],
    'shop/docs': []
  }
}

/** What Adversarial Collab wrote down about its review. */
const runOf = ({ task, names, heads, base }) => ({
  version: 1, id: 'reorder-1a2b', title: TITLE, task: '', createdAt: Date.now() - 3600_000, workspace: task, goal: 'pr', status: 'approved', lead: { agent: 'claude' },
  start: { repos: Object.fromEntries(names.map((name) => [name, { head: base[name], changes: {} }])) }, reviewers: [{ letter: 'A', name: 'Reviewer A', agent: 'codex' }], maxRounds: 3, asks: 1,
  rounds: [{ number: 1, result: 'approved', commits: ['shared', 'api', 'web'].map((name) => ({ repo: name, id: heads[name], branch: 'reorder', base: base[name], isPushed: true })), verdicts: {} }], pullRequests: {}
})

// ---- A stand-in for Orca -------------------------------------------------------------------------

/** Close to Orca's own colors. */
const COLORS = {
  light: { background: '#ffffff', foreground: '#0a0a0a', card: '#ffffff', 'card-foreground': '#0a0a0a', primary: '#171717', muted: '#f5f5f5', 'muted-foreground': '#737373', accent: '#f0f0f0', 'accent-foreground': '#171717', border: '#e5e5e5', input: '#e5e5e5', ring: '#a1a1a1' },
  dark: { background: '#0a0a0a', foreground: '#fafafa', card: '#171717', 'card-foreground': '#fafafa', primary: '#e5e5e5', muted: '#262626', 'muted-foreground': '#a1a1a1', accent: '#333333', 'accent-foreground': '#fafafa', border: '#2b2b2b', input: '#363636', ring: '#737373' }
}

/** What Orca puts into the page: its colors and fonts, and `window.orca` to talk to the worker. */
const headOf = (theme) => `<link rel="icon" href="data:,"><style>:root{${Object.entries(COLORS[theme]).map(([name, value]) => `--orca-${name}:${value}`).join(';')};--orca-font-sans:Geist,Inter,system-ui,sans-serif;--orca-font-mono:"Geist Mono","JetBrains Mono",Consolas,monospace}</style><script>
document.documentElement.classList.add('${theme}')
const heard = {}
let tell
const load = async () => tell({ version: 1, readOnly: false, content: { kind: 'text', text: await (await fetch('/document')).text() } })
new EventSource('/events').onmessage = ({ data }) => (data === 'document' ? load() : heard[data]?.())
window.orca = {
  document: { onDidChange: (handler) => { tell = handler; void load() } },
  on() {},
  shell: { async openExternal() {} },
  plugin: {
    on: (name, handler) => { heard[name] = handler },
    async request(name, input) {
      const { value, error } = await (await fetch('/ask', { method: 'POST', body: JSON.stringify({ name, input }) })).json()
      if (error) throw new Error(error)
      return value
    }
  }
}
</script>`

const TYPES = { html: 'text/html', css: 'text/css', mjs: 'text/javascript' }

/**
 * @param {{ root: string, port?: number }} where An empty folder for everything. The home folder has to be in there too.
 * @returns {Promise<{ url: string, task: string, calls: object[], review(shown?: object): Promise<void>, close(): void }>}
 *   `calls` is what the worker asked Orca for, and `review` is a press in the panel.
 */
export async function startDemo({ root, port = 0 }) {
  const work = buildShop(join(root, 'project'))
  const { shop, task, names } = work
  // Only now, because these look for the home folder.
  const [{ workerWith, deactivate }, { describe }] = await Promise.all(['worker.mjs', 'descriptions.mjs'].map((file) => import(new URL(file, source))))
  await describe(described, { folder: shop, task: 'task:task-1', by: 'Claude', checkouts: new Map(names.map((name) => [name, { branch: 'reorder', isLoose: false }])) })
  const run = join(process.env.HOME, '.adversarial-collab/runs/reorder-1a2b')
  mkdirSync(run, { recursive: true })
  writeFileSync(join(run, 'run.json'), JSON.stringify(runOf(work)))

  const handlers = new Map()
  const events = new EventEmitter()
  const calls = []
  let tab
  const answers = { 'workspace.list': { workspaces: [{ id: 'task', name: 'Order again', path: task, hostId: 'local' }, { id: 'shop', name: 'shop', path: shop, hostId: 'local' }] }, 'workspace.readContext': { workspaceId: 'task' } }
  const orca = {
    log: (text) => console.log(text),
    commands: { register() {} },
    events: { on() {} },
    panels: { handle: (name, handler) => handlers.set(name, handler), post: (name) => events.emit('post', name) },
    host: {
      async call(name, input) {
        if (answers[name]) return answers[name]
        calls.push({ name, ...input })
        if (input.path?.endsWith('.monorepofy')) {
          tab = join(task, input.path)
          // Orca tells an open page when its file says something else.
          events.emit('post', 'document')
        }
        return {}
      }
    }
  }
  const pulls = pullsOf(work)
  const ask = async (wanted) => ({ repos: new Map(wanted.map(({ slug }) => [slug, { name: slug, visibility: 'private', pulls: pulls[slug] ?? [] }])), missing: [], problem: null })
  const project = { id: 'shop', name: 'shop', folder: shop, members: names.map((name) => ({ name, folder: join(shop, name), remote: null, base: null, about: null })) }
  workerWith({ projectsInOrca: async () => [project], openPanel() {} }, { ask })(orca)

  /** Looks once more, because pull requests come a little later. */
  async function review({ view, repo, path } = {}) {
    await handlers.get('look')({})
    const [{ id }] = (await handlers.get('look')({})).view.changes
    const partNow = async () => (await handlers.get('look')({ open: { id } })).view.detail.parts.find((part) => part.repo === repo)
    let part = await partNow()
    // Nobody can press a file before the panel has it in that list, and what just changed takes a moment.
    for (const end = Date.now() + 20_000; part?.[view] && !part[view].files.some((file) => file.path === path); part = await partNow()) {
      if (Date.now() > end) throw new Error(`The panel never had ${path} in "${view}".`)
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    await handlers.get('openReview')({ id, parts: [], view, ...(part && { part: part.id, path }) })
  }
  await review()

  const server = createServer(async (request, response) => {
    const { pathname, searchParams } = new URL(request.url, 'http://demo')
    if (pathname === '/ask') {
      let text = ''
      for await (const piece of request) text += piece
      const { name, input } = JSON.parse(text)
      const answer = await handlers.get(name)(input).then((value) => ({ value: value ?? null }), (error) => ({ error: error.message }))
      return response.end(JSON.stringify(answer))
    }
    if (pathname === '/document') return response.end(readFileSync(tab))
    if (pathname === '/events') {
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      const tell = (name) => response.write(`data: ${name}\n\n`)
      events.on('post', tell)
      return request.on('close', () => events.off('post', tell))
    }
    const name = pathname === '/' ? 'index.html' : pathname.slice(1)
    if (!/^[a-z]+\.(html|css|mjs)$/.test(name)) return response.writeHead(404).end()
    const text = readFileSync(new URL(`review/${name}`, source), 'utf8')
    const theme = searchParams.get('theme') === 'dark' ? 'dark' : 'light'
    response.writeHead(200, { 'content-type': TYPES[name.split('.').at(-1)] })
    response.end(name === 'index.html' ? text.replace('<link', () => `${headOf(theme)}<link`) : text)
  })
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve))
  return {
    url: `http://127.0.0.1:${server.address().port}/`, task, calls, review,
    close() {
      deactivate()
      server.close()
      server.closeAllConnections()
    }
  }
}

/** An empty folder with a home folder in it, for whoever isn't a test and doesn't have one yet. */
export function newRoot() {
  const root = mkdtempSync(join(tmpdir(), 'monorepofy-demo-'))
  process.env.HOME = process.env.USERPROFILE = join(root, 'home')
  mkdirSync(process.env.HOME)
  return root
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = newRoot()
  const demo = await startDemo({ root, port: 4780 })
  console.log(`${demo.url} (or ${demo.url}?theme=dark)\nChange a file in ${demo.task} and watch what happens. Press Ctrl+C to stop.`)
  process.on('SIGINT', () => {
    demo.close()
    rmSync(root, { recursive: true, force: true, maxRetries: 5 })
    process.exit()
  })
}
