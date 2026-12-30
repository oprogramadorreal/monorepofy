// Stands in for GitHub's command line in a real Orca. The plugin runs it from the temporary folder, as `gh api graphql …`.
// With Node in the place of gh, that starts the file `api.js` there, which is a copy of this one. What waits for a review is
// in a file next to it, and nobody has a pull request for any other question.
const { existsSync, readFileSync } = require('node:fs')
const { join } = require('node:path')

const { query, variables } = JSON.parse(readFileSync(0, 'utf8'))
const file = join(__dirname, 'waiting.json')
const nodes = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : []
const some = (all) => ({ issueCount: all.length, nodes: all })
const repositories = [...query.matchAll(/^r(\d+): repository/gm)].map(([, r]) => [`r${r}`, { nameWithOwner: `${variables[`o${r}`]}/${variables[`n${r}`]}`, visibility: 'PRIVATE', defaultBranchRef: { name: 'main' } }])
const data = query.includes('user-review-requested') ? { viewer: { login: 'marta' }, asked: some(nodes), assigned: some([]), team: some([]) } : { viewer: { pullRequests: { nodes: [] } }, ...Object.fromEntries(repositories) }
process.stdout.write(JSON.stringify({ data }))
