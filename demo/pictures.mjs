// Draws the README's pictures of the review: node demo/pictures.mjs <folder>
import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { openBrowser } from './browser.mjs'
import { newRoot, startDemo } from './serve.mjs'

const [, , folder] = process.argv
const root = newRoot()
const demo = await startDemo({ root })
const page = await openBrowser(join(root, 'browser'))
await page.size(1200, 760, 2)
for (const theme of ['light', 'dark']) {
  await page.open(`${demo.url}?theme=${theme}`)
  await page.waitFor((wanted) => document.documentElement.classList.contains(wanted) && document.querySelectorAll('.diff').length > 2, theme)
  writeFileSync(join(folder, `review-${theme}.png`), await page.picture())
}
demo.close()
await page.close()
rmSync(root, { recursive: true, force: true, maxRetries: 5 })
