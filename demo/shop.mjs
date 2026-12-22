// A made-up shop with four repositories. An agent works on one change in all of them, in one of Orca's
// task folders, and there's a second one that only has a branch name in common.
import { execFileSync } from 'node:child_process'
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

// Starting Git takes a while on Windows, so what's only a line in a file is written and read as one.
const git = (cwd, ...args) => execFileSync('git', args, { cwd, stdio: 'pipe' })
const CONFIG = '[user]\n\tname = Ana\n\temail = ana@example.com\n[core]\n\tautocrlf = false\n[commit]\n\tgpgsign = false\n'
const write = (folder, files) => {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, path)), { recursive: true })
    writeFileSync(join(folder, path), text)
  }
}
const commit = (folder, files, message) => {
  write(folder, files)
  git(folder, 'add', '-A')
  git(folder, 'commit', '-qm', message)
}

/**
 * @param {string} root An empty folder.
 * @returns {{ shop: string, task: string, names: string[], heads: object, base: object }} The two workspaces, and the last commit of the change and of main in each repository.
 */
export function buildShop(root) {
  const shop = join(root, 'shop')
  const headOf = (name, branch) => readFileSync(join(shop, name, '.git/refs/heads', branch), 'utf8').trim()
  const push = (name, branch) => write(join(shop, name), { [`.git/refs/remotes/origin/${branch}`]: `${headOf(name, branch)}\n` })
  const start = {
    shared: {
      'src/order.ts': `/** What everybody needs to know about an order. */
export interface OrderLine {
  sku: string
  quantity: number
  price: number
}

export interface Order {
  id: string
  customerId: string
  placedAt: string
  lines: OrderLine[]
  status: 'open' | 'paid' | 'shipped' | 'cancelled'
}

export function totalOf(order: Order) {
  return order.lines.reduce((total, line) => total + line.price * line.quantity, 0)
}
`,
      'package.json': '{\n  "name": "@shop/shared",\n  "version": "1.4.0",\n  "type": "module"\n}\n'
    },
    api: {
      'src/app.ts': `import express from 'express'
import { cart } from './routes/cart'
import { orders } from './routes/orders'

export const app = express()

app.use(express.json())
app.use('/cart', cart)
app.use('/orders', orders)

app.get('/health', (_, response) => response.send('ok'))
`,
      'src/routes/orders.ts': `import { Router } from 'express'
import { db } from '../db'

export const orders = Router()

orders.get('/', async (request, response) => {
  const found = await db.orders.forCustomer(request.user.id)
  response.json(found)
})

orders.get('/:id', async (request, response) => {
  const order = await db.orders.byId(request.params.id)
  if (!order) return response.status(404).json({ error: 'not found' })
  response.json(order)
})
`,
      'src/stock.ts': `import { db } from './db'

export async function isInStock(sku: string, quantity: number) {
  const item = await db.stock.bySku(sku)
  return item.available >= quantity
}
`,
      'package-lock.json': `${JSON.stringify({ name: 'api', lockfileVersion: 3, packages: Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`node_modules/package-${i}`, { version: `1.0.${i}` }])) }, null, 2)}\n`
    },
    web: {
      'src/pages/Orders.tsx': `import { totalOf, type Order } from '@shop/shared'
import { useOrders } from '../data/orders'

export function Orders() {
  const { orders, isLoading } = useOrders()
  if (isLoading) return <Spinner />
  return (
    <ul className="orders">
      {orders.map((order) => (
        <OrderRow key={order.id} order={order} />
      ))}
    </ul>
  )
}

function OrderRow({ order }: { order: Order }) {
  return (
    <li>
      <span>{new Date(order.placedAt).toLocaleDateString()}</span>
      <span>{totalOf(order)}</span>
    </li>
  )
}
`,
      'src/pages/OldReorder.tsx': 'export const OldReorder = () => null\n',
      'src/styles.css': '.orders {\n  display: grid;\n  gap: 8px;\n}\n'
    },
    docs: { 'api.md': '# API\n\n## Orders\n\n`GET /orders` lists the orders of the customer who is signed in.\n\n`GET /orders/:id` answers with one of them.\n' }
  }
  for (const [name, files] of Object.entries(start)) {
    const folder = join(shop, name)
    mkdirSync(folder, { recursive: true })
    git(folder, 'init', '-qb', 'main')
    appendFileSync(join(folder, '.git/config'), `${CONFIG}[remote "origin"]\n\turl = https://github.com/shop/${name}.git\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n`)
    commit(folder, files, 'Start')
    push(name, 'main')
    write(folder, { '.git/refs/remotes/origin/HEAD': 'ref: refs/remotes/origin/main\n' })
  }

  // Orca's task folder for it.
  const task = join(root, 'tasks', 'reorder')
  mkdirSync(task, { recursive: true })
  const names = Object.keys(start)
  for (const name of names) git(join(shop, name), 'worktree', 'add', '-qb', 'reorder', join(task, name), 'main')
  writeFileSync(join(task, '.orca-task-folder.json'), JSON.stringify({ id: 'task-1', projectId: 'shop', taskRootPath: task, branchName: 'reorder', members: names.map((name) => ({ memberId: name, displayName: name, kind: 'git', sourcePath: join(shop, name), checkoutPath: join(task, name), relativePath: name, branch: 'reorder' })), extraRoots: [] }))
  const claude = '\n\nCo-Authored-By: Claude <noreply@anthropic.com>'

  const shared = join(task, 'shared')
  commit(shared, { 'src/order.ts': start.shared['src/order.ts'].replace("export function totalOf", `/** What a customer sends to order the same things again. */
export interface ReorderRequest {
  orderId: string
  /** Leave out what they don't want this time. */
  skus?: string[]
}

export function totalOf`), 'package.json': start.shared['package.json'].replace('1.4.0', '1.5.0') }, `Describe what it takes to order again${claude}`)

  const api = join(task, 'api')
  commit(api, {
    'src/app.ts': start.api['src/app.ts'].replace("import { orders } from './routes/orders'\n", "import { orders } from './routes/orders'\nimport { reorder } from './routes/reorder'\n").replace("app.use('/orders', orders)\n", "app.use('/orders', orders)\napp.use('/reorder', reorder)\n"),
    'src/routes/reorder.ts': `import { Router } from 'express'
import type { ReorderRequest } from '@shop/shared'
import { db } from '../db'
import { isInStock } from '../stock'

export const reorder = Router()

/**
 * Puts the lines of an old order in the cart again. What's sold out
 * stays behind, and the answer says so.
 */
reorder.post('/', async (request, response) => {
  const { orderId, skus } = request.body as ReorderRequest
  const order = await db.orders.byId(orderId)
  if (!order || order.customerId !== request.user.id) {
    return response.status(404).json({ error: 'not found' })
  }
  const wanted = order.lines.filter(({ sku }) => !skus || skus.includes(sku))
  const soldOut = []
  for (const { sku, quantity } of wanted) {
    if (await isInStock(sku, quantity)) await db.cart.add(request.user.id, sku, quantity)
    else soldOut.push(sku)
  }
  response.status(201).json({ added: wanted.length - soldOut.length, soldOut })
})
`,
    'package-lock.json': start.api['package-lock.json'].replaceAll('"1.0.1', '"1.2.1')
  }, `Add a route that puts an old order in the cart again${claude}`)
  commit(api, { 'src/stock.ts': start.api['src/stock.ts'].replace('  return item.available >= quantity', '  return (item?.available ?? 0) >= quantity') }, `Treat something that is no longer sold as out of stock${claude}`)

  const web = join(task, 'web')
  commit(web, {
    'src/pages/Orders.tsx': start.web['src/pages/Orders.tsx'].replace("import { useOrders } from '../data/orders'\n", "import { ReorderButton } from '../parts/ReorderButton'\nimport { useOrders } from '../data/orders'\n").replace('<span>{totalOf(order)}</span>', "<span>{formatPrice(totalOf(order))}</span>\n      {order.status !== 'cancelled' && <ReorderButton order={order} />}"),
    'src/parts/ReorderButton.tsx': `import type { Order } from '@shop/shared'
import { useReorder } from '../data/orders'

export function ReorderButton({ order }: { order: Order }) {
  const { reorder, isSending } = useReorder(order.id)
  return (
    <button disabled={isSending} onClick={() => reorder()}>
      Order again
    </button>
  )
}
`
  }, `Show "Order again" next to every past order${claude}`)
  git(web, 'rm', '-q', 'src/pages/OldReorder.tsx')
  commit(web, {}, `Remove the old page that nobody used${claude}`)
  write(web, { 'src/styles.css': '.orders {\n  display: grid;\n  gap: 12px;\n}\n\n.orders button {\n  justify-self: end;\n}\n', 'src/parts/Notice.tsx': 'export function Notice({ text }: { text: string }) {\n  return <p role="status">{text}</p>\n}\n' })

  const docs = join(task, 'docs')
  write(docs, { 'api.md': `${start.docs['api.md']}\n## Order again\n\n\`POST /reorder\` puts the lines of an old order in the cart. Send the \`orderId\`, and \`skus\` when it's only about some of them.\n` })

  for (const name of ['shared', 'api', 'web']) push(name, 'reorder')
  // Another one that only has a branch name in common, in the original folders.
  for (const name of ['web', 'docs']) {
    const folder = join(shop, name)
    git(folder, 'switch', '-qc', 'dark-mode')
    commit(folder, name === 'web' ? { 'src/styles.css': `${start.web['src/styles.css']}\n@media (prefers-color-scheme: dark) {\n  .orders { color: white; }\n}\n` } : { 'colors.md': '# Colors\n\nEvery page has a dark version.\n' }, name === 'web' ? 'Follow the dark mode of the system' : 'Say how colors work in dark mode')
  }
  const all = (branch) => Object.fromEntries(names.map((name) => [name, headOf(name, branch)]))
  return { shop, task, names, heads: all('reorder'), base: all('main') }
}
