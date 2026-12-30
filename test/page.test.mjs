// The review page in a real browser, with the real worker behind it and real repositories.
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { git, newFolder, read, write } from './helpers.mjs'
import { hasBrowser, openBrowser } from '../demo/browser.mjs'
import { startDemo } from '../demo/serve.mjs'

describe('the review page', { skip: !hasBrowser && "there's no browser on this computer" }, () => {
  let demo, page
  before(async () => {
    page = await openBrowser(newFolder())
    demo = await startDemo({ root: newFolder() })
    await page.size(1360, 860)
    await page.open(demo.url)
    await page.waitFor(() => document.querySelectorAll('.diff').length > 2)
  })
  after(async () => {
    demo?.close()
    await page?.close()
  })

  const textsOf = (selector) => page.run((wanted) => [...document.querySelectorAll(wanted)].map((element) => element.textContent), selector)
  const textOf = async (selector) => (await textsOf(selector))[0]
  const press = (label) => page.run((wanted) => [...document.querySelectorAll('button')].find((button) => button.textContent === wanted).click(), label)
  /** Everything about one file, by the end of its path. */
  const file = (path) => page.run((wanted) => {
    const element = [...document.querySelectorAll('.file')].find((item) => item.querySelector('.path').textContent.endsWith(wanted))
    return element && { text: element.textContent, isClosed: element.classList.contains('is-closed'), tags: [...element.querySelectorAll('.tag')].map((tag) => tag.textContent) }
  }, path)
  const waitForText = (words) => page.waitFor((wanted) => document.getElementById('content').textContent.includes(wanted), words)

  test('has the files of all repositories, in the order to merge them', async () => {
    assert.equal(await textOf('#title'), 'Let customers order the same things again')
    assert.deepEqual(await textsOf('#order li'), ['1shared#41 open', '2api#187 open', '3docsno pull request', '3web#266 draft'])
    assert.deepEqual(await textsOf('.repo h2'), ['shared', 'api', 'docs', 'web'])
    assert.deepEqual(await textsOf('.file .path'), [
      'package.json', 'src/order.ts', 'package-lock.json', 'src/app.ts', 'src/stock.ts', 'src/routes/reorder.ts', 'api.md',
      'src/styles.css', 'src/pages/OldReorder.tsx', 'src/pages/Orders.tsx', 'src/parts/Notice.tsx', 'src/parts/ReorderButton.tsx'
    ])
    assert.match((await file('src/order.ts')).text, /export interface ReorderRequest/)
    // Every line is as wide as its file, also below the title of a part.
    assert.deepEqual(await page.run(() => [...document.querySelectorAll('.diff')].filter((table) => [...table.rows].some((row) => row.getBoundingClientRect().right - row.lastChild.getBoundingClientRect().right > 1)).length), 0)
    // Nobody reads these first, so they wait for somebody to open them.
    assert.deepEqual([(await file('package-lock.json')).isClosed, (await file('OldReorder.tsx')).isClosed], [true, true])
  })

  test('marks a file as viewed, goes on to the next one, and says when it changes again', async () => {
    await page.press('v')
    await page.waitFor(() => document.getElementById('reading').textContent === '1 of 12 files viewed')
    assert.equal((await file('package.json')).isClosed, true)
    assert.equal(await page.run(() => document.querySelector('[aria-current=true]').textContent.includes('order.ts')), true)
    write(demo.task, 'shared/package.json', read(demo.task, 'shared/package.json').replace('1.5.0', '1.6.0'))
    await waitForText('"version": "1.6.0"')
    const { tags, isClosed } = await file('package.json')
    assert.deepEqual([tags, isClosed], [['not committed', 'changed since you viewed it'], false])
  })

  test("leaves the reader's selection alone while somebody else works", async () => {
    const selected = await page.run(() => {
      const code = [...document.querySelectorAll('.file .code')].find((cell) => cell.textContent.includes('ReorderRequest'))
      getSelection().selectAllChildren(code)
      return getSelection().toString()
    })
    assert.match(selected, /ReorderRequest/)
    write(demo.task, 'docs/api.md', `${read(demo.task, 'docs/api.md')}\nWritten just now.\n`)
    await waitForText('Written just now.')
    assert.equal(await page.run(() => getSelection().toString()), selected)
  })

  test('shows what is in a repository as text, whatever it says', async () => {
    const code = '<img src="x" onerror="document.title = 1"><script>document.title = 2</script>'
    write(demo.task, 'docs/api.md', `${read(demo.task, 'docs/api.md')}\n${code}\n`)
    await waitForText(code)
    assert.deepEqual(await page.run(() => [document.querySelectorAll('#content img, #content script').length, document.title]), [0, 'Let customers order the same things again'])
  })

  test('can show only a part of the work, and both sides next to each other', async () => {
    await press('Not committed')
    await page.waitFor(() => document.querySelectorAll('.file').length === 4)
    assert.deepEqual(await textsOf('.file .path'), ['package.json', 'api.md', 'src/styles.css', 'src/parts/Notice.tsx'])
    await press('Split')
    await page.waitFor(() => [...document.querySelectorAll('.diff tr')].some((row) => row.textContent.includes('gap: 8px') && row.textContent.includes('gap: 12px')))
  })

  test('follows what somebody presses in the panel, and opens the file in Orca', async () => {
    // The page still shows what isn't committed, and this file is. It's also closed at first, because it's deleted.
    await demo.review({ repo: 'web', path: 'src/pages/OldReorder.tsx' })
    await waitForText('export const OldReorder')
    assert.equal((await textsOf('.file .path')).length, 12)
    await demo.review({ repo: 'api', path: 'src/stock.ts' })
    await page.waitFor(() => document.querySelector('[aria-current=true]').textContent.includes('stock.ts'))
    await page.run(() => [...document.querySelectorAll('.file')].find((item) => item.textContent.includes('stock.ts')).querySelector('[title="Open this file in Orca"]').click())
    await page.waitFor(() => new Promise((resolve) => setTimeout(resolve, 300, true)))
    assert.deepEqual(demo.calls.at(-1), { name: 'editor.open', workspaceId: 'task', path: 'api/src/stock.ts' })
  })

  test('shows the lines of the list that somebody pressed a file in', async () => {
    const [path, before] = ['src/stock.ts', read(demo.task, 'api/src/stock.ts')]
    /** The one way to look at it, and the lines that are new there. */
    const shown = () => page.run(() => {
      const element = [...document.querySelectorAll('.file')].find((item) => item.querySelector('.path').textContent.endsWith('src/stock.ts'))
      return { way: document.querySelector('#views [aria-pressed=true]').textContent, added: [...(element?.querySelectorAll('.code.added') ?? [])].map((cell) => cell.textContent), at: element && Math.round(element.getBoundingClientRect().top - document.getElementById('content').getBoundingClientRect().top) }
    })
    const isShown = (way) => page.waitFor((wanted) => document.querySelector('#views [aria-pressed=true]').textContent === wanted && [...document.querySelectorAll('.file')].some((item) => item.querySelector('.path').textContent.endsWith('src/stock.ts') && item.querySelector('.code.added')), way)
    write(demo.task, `api/${path}`, `${before}// Only just now.\n`)
    await demo.review({ view: 'loose', repo: 'api', path })
    await isShown('Not committed')
    assert.deepEqual((await shown()).added, ['// Only just now.'])
    await demo.review({ view: 'committed', repo: 'api', path })
    await isShown('Committed')
    const { added, at } = await shown()
    assert.ok(added.length && !added.includes('// Only just now.') && Math.abs(at) < 2, 'the file is at the top, with what is committed')
    // Whoever chooses something else on the page keeps that, whatever changes. Until they press a file in the panel again.
    await press('All work')
    await isShown('All work')
    write(demo.task, `api/${path}`, `${before}// Only just now.\n// And once more.\n`)
    await waitForText('// And once more.')
    assert.equal((await shown()).way, 'All work')
    await demo.review({ view: 'committed', repo: 'api', path })
    await isShown('Committed')
    await demo.review({ view: 'all' })
    await isShown('All work')
    write(demo.task, `api/${path}`, before)
  })

  test('has both halves of a file that is partly staged', async () => {
    const [path, before] = ['api/src/stock.ts', read(demo.task, 'api/src/stock.ts')]
    write(demo.task, path, `${before}// Ready.\n`)
    git(`${demo.task}/api`, 'add', 'src/stock.ts')
    write(demo.task, path, `${before}// Not ready.\n`)
    await demo.review({ view: 'loose', repo: 'api', path: 'src/stock.ts' })
    const has = (words) => page.waitFor((wanted) => {
      const element = [...document.querySelectorAll('.file')].find((item) => item.querySelector('.path').textContent.endsWith('src/stock.ts'))
      return JSON.stringify([...(element?.querySelectorAll('.code.added, .code.removed') ?? [])].map((cell) => cell.textContent)) === wanted
    }, JSON.stringify(words))
    // What Git says about the index can come a moment after the lines.
    await page.waitFor(() => [...document.querySelectorAll('.group')].some(({ textContent }) => textContent === 'Partly staged'))
    await has(['// Not ready.'])
    await press('Staged')
    await has(['// Ready.'])
    // Who only looks at one half hasn't read the file.
    const viewedBox = () => page.run(() => {
      const box = [...document.querySelectorAll('.file')].find((item) => item.querySelector('.path').textContent.endsWith('src/stock.ts')).querySelector('.viewed-box input')
      return [box.disabled, box.checked]
    })
    assert.deepEqual(await viewedBox(), [true, false])
    // The list in the panel has all of its edits, so that's what pressing it there shows.
    await demo.review({ view: 'loose', repo: 'api', path: 'src/stock.ts' })
    await has(['// Not ready.'])
    await page.waitFor(() => !document.querySelector('.viewed-box :disabled'))
    assert.deepEqual(await viewedBox(), [false, false])
    // Nobody has read what isn't there yet, however fast they press the key.
    await press('Staged')
    await has(['// Ready.'])
    await page.run(() => {
      const { request } = orca.plugin
      window.asked = []
      orca.plugin.request = async (name, input) => {
        window.asked.push(name)
        if (name === 'review.patch') await new Promise((resolve) => (window.letGo = resolve))
        return request(name, input)
      }
      window.asBefore = () => {
        orca.plugin.request = request
        window.letGo()
      }
    })
    for (let i = 0; i < 3; i++) await page.press('v')
    assert.deepEqual([await textsOf('.file .switch [aria-pressed=true]'), await viewedBox()], [['All edits'], [true, false]])
    assert.deepEqual(await page.run(() => window.asked.filter((name) => name === 'review.mark')), [])
    await page.run(() => window.asBefore())
    await has(['// Not ready.'])
    await page.press('v')
    const isViewed = (isIt) => page.waitFor((wanted) => [...document.querySelectorAll('.file')].find((item) => item.querySelector('.path').textContent.endsWith('src/stock.ts')).querySelector('.viewed-box input').checked === wanted, isIt)
    await isViewed(true)
    // That went on to the next file. Pressing this one opens it again, and then the key takes it back.
    await demo.review({ view: 'loose', repo: 'api', path: 'src/stock.ts' })
    await has(['// Not ready.'])
    await page.waitFor(() => document.querySelector('[aria-current=true]').textContent.includes('stock.ts'))
    await page.press('v')
    await isViewed(false)
    await press('Not staged')
    await has(['// Ready.', '// Not ready.'])
    // Somebody stages the rest, so there's nothing left to choose.
    git(`${demo.task}/api`, 'add', 'src/stock.ts')
    await page.run(() => void heard.changed())
    await page.waitFor(() => !document.querySelector('.file .switch'))
    await has(['// Not ready.'])
    git(`${demo.task}/api`, 'reset', '-q', '--', 'src/stock.ts')
    write(demo.task, path, before)
  })

  test('keeps up while somebody works without a break', async () => {
    await page.run(() => {
      const { request } = orca.plugin
      window.takeABreak = () => void (orca.plugin.request = request)
      orca.plugin.request = async (name, input) => {
        const answer = await request(name, input)
        // Before the page has it, there's already something newer.
        if (name === 'review.load') heard.changed()
        return answer
      }
    })
    write(demo.task, 'docs/new.md', 'Just written.\n')
    await page.run(() => void heard.changed())
    await waitForText('new.md').finally(() => page.run(() => window.takeABreak()))
  })

  test('never fails without telling anybody', () => {
    assert.deepEqual(page.errors, [])
  })
})
