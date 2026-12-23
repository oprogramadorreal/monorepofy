// Files in Git LFS, which keeps the large ones somewhere else.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, utimesSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { looseFiles, patchOf } from '../src/git.mjs'
import { asSeen, commit, git, newFeature, seen, write } from './helpers.mjs'

const sha256 = (content) => createHash('sha256').update(content).digest('hex')
const image = (letter) => Buffer.from(`\0PNG ${letter.repeat(3000)}`)
const [OLD, NEW] = [image('a'), image('b')]

/** A repository where a commit has two pictures in LFS, as it is for somebody who works with LFS. */
function newPictures() {
  const { folder } = newFeature()
  commit(folder, { '.gitattributes': '*.png filter=lfs diff=lfs merge=lfs -text\n' })
  /** What Git has for a file is this text, and here is its ID. */
  const idOf = (content) => execFileSync('git', ['hash-object', '-w', '--no-filters', '--stdin'], { cwd: folder, input: `version https://git-lfs.github.com/spec/v1\noid sha256:${sha256(content)}\nsize ${content.length}\n`, encoding: 'utf8' }).trim()
  const stage = (name, content) => git(folder, 'update-index', '--add', '--cacheinfo', `100644,${idOf(content)},${name}`)
  for (const name of ['logo.png', 'icon.png']) stage(name, OLD)
  git(folder, 'commit', '-qm', 'Add the pictures')
  for (const name of ['logo.png', 'icon.png']) write(folder, name, OLD)
  // LFS keeps a copy of everything that Git asks it about. This one only shows that somebody asked.
  const leaveTrace = `node -e "require('fs').mkdirSync('.git/lfs', { recursive: true }); process.exit(1)"`
  for (const [name, value] of Object.entries({ clean: leaveTrace, smudge: leaveTrace, process: leaveTrace, required: 'true' })) git(folder, 'config', `filter.lfs.${name}`, value)
  return { folder, base: git(folder, 'rev-parse', 'HEAD'), idOf, stage }
}

test('a file in LFS only changed when its content did, and nobody asks LFS', async () => {
  const { folder, base, idOf, stage } = newPictures()
  const now = async () => {
    const { look, files } = await seen(folder, base)
    const { staged, unstaged } = await looseFiles(look)
    return { files, loose: look.files.map(({ path, state }) => `${state} ${path}`), staged: staged.map(({ path }) => path), unstaged: unstaged.map(({ path }) => path) }
  }
  // Git never saw these files, so it isn't sure about them.
  assert.deepEqual(await now(), { files: {}, loose: [], staged: [], unstaged: [] })

  write(folder, 'logo.png', NEW)
  write(folder, 'new.png', NEW)
  utimesSync(join(folder, 'icon.png'), new Date(1000), new Date(1000))
  const { files, ...changed } = await now()
  assert.deepEqual(changed, { loose: ['.M logo.png', '? new.png'], staged: [], unstaged: ['logo.png', 'new.png'] })
  // Committing them changes nothing about them.
  assert.deepEqual([files['logo.png'].before, files['logo.png'].after, files['new.png'].after], [idOf(OLD), idOf(NEW), idOf(NEW)])
  assert.deepEqual(await patchOf(asSeen(folder), { from: base, to: null }, files['logo.png']), { text: '', isBinary: true })

  stage('logo.png', NEW)
  assert.deepEqual({ ...(await now()), files: null }, { files: null, loose: ['M. logo.png', '? new.png'], staged: ['logo.png'], unstaged: ['new.png'] })
  // The next commit would still change it.
  write(folder, 'logo.png', OLD)
  const back = await now()
  assert.deepEqual([back.loose, back.files['logo.png'].isUndone], [['MM logo.png', '? new.png'], true])
  assert.equal(existsSync(join(folder, '.git/lfs')), false)
})

test('the real LFS keeps no copies either, and gives the same IDs', async (t) => {
  try {
    execFileSync('git', ['lfs', 'version'], { stdio: 'pipe' })
  } catch {
    return t.skip("Git LFS isn't on this computer.")
  }
  const { folder, base } = newFeature()
  git(folder, 'lfs', 'install', '--local', '--skip-repo')
  git(folder, 'lfs', 'track', '*.png')
  commit(folder, { 'logo.png': OLD, 'icon.png': OLD, 'empty.png': '' })
  const hasCopy = (content) => existsSync(join(folder, '.git/lfs/objects', sha256(content).slice(0, 2), sha256(content).slice(2, 4), sha256(content)))
  assert.deepEqual([(await seen(folder, base)).look.files, hasCopy(OLD)], [[], true])
  write(folder, 'logo.png', NEW)
  write(folder, 'new.png', image('c'))
  for (const name of ['icon.png', 'empty.png']) utimesSync(join(folder, name), new Date(1000), new Date(1000))
  const before = await seen(folder, base)
  await looseFiles(before.look)
  assert.deepEqual([before.look.files.map(({ path, state }) => `${state} ${path}`), hasCopy(NEW), hasCopy(image('c'))], [['.M logo.png', '? new.png'], false, false])
  commit(folder)
  const after = await seen(folder, base)
  assert.deepEqual([after.look.files, hasCopy(NEW)], [[], true])
  for (const path of ['logo.png', 'new.png', 'icon.png', 'empty.png']) assert.equal(before.files[path].after, after.files[path].after, path)
})
