// Draws the pictures for the README and for Settings → Plugins: node demo/pictures.mjs <folder>
// The panel in them is drawn by the Orca on this computer, so it only runs on one that nobody uses:
// see .github/workflows/pictures.yml.
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { connectTo, openBrowser } from './browser.mjs'
import { newRoot, startDemo } from './serve.mjs'

const { CI, ORCA_CLI_COMMAND, ORCA_PORT } = process.env
if (!CI) throw new Error("This draws in the Orca on this computer, so it only runs on one of GitHub's.")

const folder = resolve(process.argv[2])
const plugin = resolve(import.meta.dirname, '..')
// The demo has a home folder of its own, and Orca's command line has to find the real one.
const env = { ...process.env }
const root = newRoot()
const demo = await startDemo({ root })
mkdirSync(folder, { recursive: true })

// Orca saves one dot for every point of its window. Twice as large, the panel is sharp on every screen.
const orca = await connectTo(ORCA_PORT)
await orca.run((level) => window.api.ui.setZoomLevel(level), Math.log(2) / Math.log(1.2))
orca.close()

const page = await openBrowser(join(root, 'browser'))

/** Now and then, Orca draws its own window instead of the panel. A panel has nothing at its right edge, from the top to the bottom. */
const isPanel = (file) => page.run(async (source) => {
  const image = Object.assign(new Image(), { src: source })
  await image.decode()
  const canvas = Object.assign(document.createElement('canvas'), { width: 1, height: image.height })
  const context = canvas.getContext('2d')
  context.drawImage(image, 4 - image.width, 0)
  const colors = new Uint32Array(context.getImageData(0, 0, 1, image.height).data.buffer)
  return colors.every((color) => color === colors[0])
}, `data:image/png;base64,${readFileSync(file, 'base64')}`)

/** Lets Orca draw one of the states in src/panel.check.ts, and says where the picture is. */
async function panel(state, theme) {
  const file = join(root, `${state}-${theme}.png`)
  for (let tries = 0; tries < 10; tries++) {
    const { status, stdout, stderr } = spawnSync(ORCA_CLI_COMMAND, ['plugin', 'shot', plugin, '--scenario', state, '--theme', theme, '--width', '400', '--out', file], { encoding: 'utf8', env })
    if (status) throw new Error(stdout + stderr)
    if (await isPanel(file)) return pathToFileURL(file).href
  }
  throw new Error(`Orca only draws its own window instead of "${state}".`)
}

/** Draws a page into a file, and says where it is. */
async function draw(file, size, url, isDone, ...values) {
  await page.size(...size)
  await page.open(url)
  await page.waitFor(isDone, ...values)
  writeFileSync(file, await page.picture())
  return pathToFileURL(file).href
}
/** Draws one of the pages next to this file, with pictures in it. */
const drawWith = (file, size, name, options) =>
  draw(join(folder, file), size, `${new URL(name, import.meta.url)}?${new URLSearchParams(options)}`, () => document.images.length > 0 && [...document.images].every(({ complete, naturalWidth }) => complete && naturalWidth))

for (const theme of ['light', 'dark']) {
  const drawn = []
  for (const state of ['list', 'ready to merge', 'repositories', 'one of the repositories', 'reviews', 'something changed after a review', 'the repositories of a group', 'a group that can be anything']) drawn.push(await panel(state, theme))
  const [list, change, all, one, waiting, reviewed, group, question] = drawn
  const review = await draw(join(root, `review-${theme}.png`), [1040, 680, 2], `${demo.url}?theme=${theme}`, (wanted) => document.documentElement?.classList.contains(wanted) && document.querySelectorAll('.diff').length > 2, theme)
  await drawWith(`panel-${theme}.png`, [1760, 1100], 'frame.html', [['theme', theme], ['picture', list], ['picture', change]])
  await drawWith(`repositories-${theme}.png`, [1760, 1100], 'frame.html', [['theme', theme], ['picture', all], ['picture', one]])
  await drawWith(`group-${theme}.png`, [1760, 1100], 'frame.html', [['theme', theme], ['picture', group], ['picture', question]])
  await drawWith(`reviews-${theme}.png`, [1760, 1100], 'frame.html', [['theme', theme], ['picture', waiting], ['picture', reviewed]])
  await drawWith(`review-${theme}.png`, [1760, 1100], 'frame.html', [['theme', theme], ['picture', review]])
  if (theme === 'dark') await drawWith('cover.png', [1600, 1000], 'cover.html', { change })
}
demo.close()
await page.close()
rmSync(root, { recursive: true, force: true, maxRetries: 5 })
