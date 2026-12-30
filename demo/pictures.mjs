// Draws the pictures for the README and for Settings → Plugins: node demo/pictures.mjs <folder>
// The panel in them is drawn by the Orca on this computer, so it only runs on one that nobody uses:
// see .github/workflows/pictures.yml.
import { spawnSync } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { connectTo, openBrowser, skipWelcome } from './browser.mjs'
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
await skipWelcome(orca)
orca.close()

/** Lets Orca draw one of the states in src/panel.check.ts, and says where the picture is. */
function panel(state, theme) {
  const file = join(root, `${state}-${theme}.png`)
  const { status, stdout, stderr } = spawnSync(ORCA_CLI_COMMAND, ['plugin', 'shot', plugin, '--scenario', state, '--theme', theme, '--width', '400', '--out', file], { encoding: 'utf8', env })
  if (status) throw new Error(stdout + stderr)
  return pathToFileURL(file).href
}

const page = await openBrowser(join(root, 'browser'))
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

// Right after it starts, Orca draws its own window instead, so the first picture is for nobody.
panel('empty', 'dark')
for (const theme of ['light', 'dark']) {
  const [list, change, all, one, waiting, reviewed, group, question] = ['list', 'ready to merge', 'repositories', 'one of the repositories', 'reviews', 'something changed after a review', 'the repositories of a group', 'a group that can be anything'].map((state) => panel(state, theme))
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
