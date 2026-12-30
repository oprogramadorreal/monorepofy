import assert from 'node:assert/strict'
import test from 'node:test'
import { forget, setViewed, stateOf } from '../src/viewed.mjs'
import { write } from './helpers.mjs'

const part = { source: '/code/shop/api', branch: 'login' }
const file = (after, path = 'app.js') => ({ path, before: 'a', after })

test('a file that changed since somebody viewed it is new again, and says so', async () => {
  assert.equal(stateOf(part, file('b')), 'new')
  await setViewed(part, [file('b')], true)
  assert.deepEqual([stateOf(part, file('b')), stateOf(part, file('c')), stateOf({ ...part, branch: 'other' }, file('b'))], ['viewed', 'changed', 'new'])
  // The next time Orca starts, it's still known.
  forget()
  assert.equal(stateOf(part, file('b')), 'viewed')
  await setViewed(part, [file('b')], false)
  forget()
  assert.equal(stateOf(part, file('b')), 'new')
})

test('what is committed and what is not are read apart, and together they are everything', async () => {
  const work = { ...part, branch: 'halves' }
  const [committed, loose, all] = [['a', 'b'], ['b', 'c'], ['a', 'c']].map(([before, after]) => ({ path: 'app.js', before, after }))
  const seen = () => [stateOf(work, committed, 'committed'), stateOf(work, loose, 'loose'), stateOf(work, all)]
  await setViewed(work, [loose], true, 'loose')
  assert.deepEqual(seen(), ['new', 'viewed', 'new'])
  await setViewed(work, [committed], true, 'committed')
  assert.deepEqual(seen(), ['viewed', 'viewed', 'viewed'])
  // Somebody changes it once more. What's committed is still the same.
  const [later, now] = [{ ...loose, after: 'd' }, { ...all, after: 'd' }]
  assert.deepEqual([stateOf(work, committed, 'committed'), stateOf(work, later, 'loose')], ['viewed', 'changed'])
  // Then all of it gets committed. Who read each step has read that too.
  await setViewed(work, [later], true, 'loose')
  assert.deepEqual([stateOf(work, now), stateOf(work, now, 'committed')], ['viewed', 'viewed'])
  await setViewed(work, [{ ...loose, before: 'd', after: 'e' }], true, 'loose')
  assert.deepEqual([stateOf(work, now, 'committed'), stateOf(work, { ...all, after: 'e' })], ['viewed', 'viewed'])
})

test('who read all of a file did not see what a commit adds and somebody takes out again', async () => {
  const work = { ...part, branch: 'whole' }
  const [committed, loose, all] = [['a', 'b'], ['b', 'c'], ['a', 'c']].map(([before, after]) => ({ path: 'app.js', before, after }))
  await setViewed(work, [all], true)
  assert.deepEqual([stateOf(work, all), stateOf(work, committed, 'committed'), stateOf({ ...work, files: [all] }, loose, 'loose')], ['viewed', 'new', 'new'])
  // But when it changes after that, it's what isn't committed that is different.
  const [later, now] = [{ ...loose, after: 'd' }, { ...all, after: 'd' }]
  assert.deepEqual([stateOf(work, now), stateOf({ ...work, files: [now] }, later, 'loose')], ['changed', 'changed'])
  // Without a commit, both are the same.
  const alone = { ...part, branch: 'alone' }
  await setViewed(alone, [all], true)
  assert.equal(stateOf(alone, all, 'loose'), 'viewed')
})

test('taking back that somebody read a file is for every way that shows the same', async () => {
  const work = { ...part, branch: 'back' }
  const [committed, loose, all] = [['a', 'b'], ['b', 'c'], ['a', 'c']].map(([before, after]) => ({ path: 'app.js', before, after }))
  await setViewed(work, [committed], true, 'committed')
  await setViewed(work, [loose], true, 'loose')
  await setViewed(work, [all], false)
  assert.deepEqual([stateOf(work, committed, 'committed'), stateOf(work, loose, 'loose'), stateOf(work, all)], ['new', 'new', 'new'])
  // Without a commit, it's one and the same file.
  await setViewed(work, [all], true, 'loose')
  assert.equal(stateOf(work, all), 'viewed')
  await setViewed(work, [all], false)
  assert.deepEqual([stateOf(work, all), stateOf(work, all, 'loose')], ['new', 'new'])
})

test('a file that is back to how it was shows nothing, so that says nothing about its commit', async () => {
  const work = { ...part, branch: 'undone' }
  const committed = { path: 'app.js', before: 'a', after: 'b' }
  const [loose, all] = [{ ...committed, before: 'b', after: 'a' }, { ...committed, isUndone: true }]
  const seen = () => [stateOf(work, committed, 'committed'), stateOf({ ...work, files: [all] }, loose, 'loose'), stateOf(work, all)]
  await setViewed(work, [all], true)
  assert.deepEqual(seen(), ['new', 'new', 'viewed'])
  await setViewed(work, [all], false)
  await setViewed(work, [committed], true, 'committed')
  assert.deepEqual(seen(), ['viewed', 'new', 'new'])
  await setViewed(work, [loose], true, 'loose')
  assert.deepEqual(seen(), ['viewed', 'viewed', 'viewed'])
  await setViewed(work, [all], false)
  assert.deepEqual(seen(), ['new', 'new', 'new'])
})

test('a file with another mode has more to see than one with the same text', async () => {
  const work = { ...part, branch: 'mode' }
  const [text, both] = [file('b'), { ...file('b'), isSameMode: false }]
  await setViewed(work, [text], true, 'pull')
  assert.deepEqual([stateOf(work, text), stateOf(work, both)], ['viewed', 'new'])
  await setViewed(work, [both], true, 'committed')
  await setViewed(work, [{ ...file('c'), before: 'b' }], true, 'loose')
  assert.deepEqual([stateOf(work, text), stateOf(work, both), stateOf(work, { ...file('c'), isSameMode: false }), stateOf(work, file('c'))], ['viewed', 'viewed', 'viewed', 'viewed'])
})

test('taking it back for a pull request with the same is for both halves too', async () => {
  const work = { ...part, branch: 'pull' }
  const [committed, loose, all] = [['a', 'b'], ['b', 'c'], ['a', 'c']].map(([before, after]) => ({ path: 'app.js', before, after }))
  await setViewed(work, [committed], true, 'committed')
  await setViewed(work, [loose], true, 'loose')
  assert.equal(stateOf(work, all, 'pull'), 'viewed')
  await setViewed(work, [all], false, 'pull')
  assert.deepEqual([stateOf(work, all, 'pull'), stateOf(work, all), stateOf(work, committed, 'committed'), stateOf(work, loose, 'loose')], ['new', 'new', 'new', 'new'])
})

test('what somebody read before a commit still counts after the next edit', async () => {
  const [committed, loose, all] = [['a', 'b'], ['b', 'c'], ['a', 'c']].map(([before, after]) => ({ path: 'app.js', before, after }))
  // While nothing is committed, all of the work and what isn't committed are the same. So it doesn't matter where they read it.
  for (const way of ['loose', 'all', 'pull']) {
    const work = { ...part, branch: `before ${way}` }
    await setViewed(work, [committed], true, way)
    assert.deepEqual([stateOf(work, committed, 'committed'), stateOf(work, all) === 'viewed'], ['viewed', false])
    await setViewed(work, [loose], true, 'loose')
    assert.deepEqual([stateOf(work, committed, 'committed'), stateOf(work, loose, 'loose'), stateOf(work, all)], ['viewed', 'viewed', 'viewed'])
    // Once more, and all of it gets committed.
    const [later, now] = [{ ...loose, before: 'c', after: 'd' }, { ...all, after: 'd' }]
    assert.equal(stateOf(work, all, 'committed'), 'viewed')
    await setViewed(work, [later], true, 'loose')
    assert.deepEqual([stateOf(work, all, 'committed'), stateOf(work, now), stateOf(work, now, 'committed')], ['viewed', 'viewed', 'viewed'])
    await setViewed(work, [now], false)
    assert.deepEqual([stateOf(work, now), stateOf(work, later, 'loose')], ['new', 'new'])
  }
})

test('all of the work also says that a file changed again when somebody read it before a commit', async () => {
  const work = { ...part, branch: 'again' }
  await setViewed(work, [file('b')], true, 'loose')
  const now = file('c')
  assert.deepEqual([stateOf({ ...work, files: [now], loose: [now] }, now, 'loose'), stateOf({ ...work, files: [now], loose: [now] }, now), stateOf(work, now, 'committed'), stateOf(work, now, 'pull')], ['changed', 'changed', 'changed', 'new'])
  // Only the next commit would still change it.
  const back = { path: 'app.js', before: null, after: 'a', isUndone: true }
  assert.equal(stateOf({ ...work, files: [back], loose: [back] }, back), 'changed')
  // Both halves were all of it. One of them wasn't.
  const other = { ...part, branch: 'again in two' }
  await setViewed(other, [file('b')], true, 'committed')
  assert.equal(stateOf(other, now), 'new')
  await setViewed(other, [{ ...file('x'), before: 'b' }], true, 'loose')
  assert.equal(stateOf(other, now), 'changed')
})

test('only the newest marks are kept, and a broken file is as good as none', async () => {
  await setViewed(part, Array.from({ length: 10_001 }, (_, index) => file('b', `${index}.js`)), true)
  assert.deepEqual([stateOf(part, file('b', '0.js')), stateOf(part, file('b', '10000.js'))], ['new', 'viewed'])
  write(process.env.HOME, '.monorepofy/viewed.json', '{"files": 7}')
  forget()
  assert.equal(stateOf(part, file('b', '10000.js')), 'new')
})
