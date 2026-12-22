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

test('only the newest marks are kept, and a broken file is as good as none', async () => {
  await setViewed(part, Array.from({ length: 10_001 }, (_, index) => file('b', `${index}.js`)), true)
  assert.deepEqual([stateOf(part, file('b', '0.js')), stateOf(part, file('b', '10000.js'))], ['new', 'viewed'])
  write(process.env.HOME, '.monorepofy/viewed.json', '{"files": 7}')
  forget()
  assert.equal(stateOf(part, file('b', '10000.js')), 'new')
})
