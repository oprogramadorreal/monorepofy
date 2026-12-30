// Stands in for GitHub's command line in a real Orca. The plugin runs that from the temporary folder, as `gh api graphql …`.
// With Node in the place of gh, it starts the file `api.js` there, and that one calls this with the file that says what waits
// for a review. For any other question, nobody has a pull request.
const { existsSync, readFileSync } = require('node:fs')

module.exports = (file) => {
  const { query, variables } = JSON.parse(readFileSync(0, 'utf8'))
  const nodes = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : []
  const some = (all) => ({ issueCount: all.length, nodes: all })
  const repositories = [...query.matchAll(/^r(\d+): repository/gm)].map(([, r]) => [`r${r}`, { nameWithOwner: `${variables[`o${r}`]}/${variables[`n${r}`]}`, visibility: 'PRIVATE', defaultBranchRef: { name: 'main' } }])
  const data = query.includes('user-review-requested') ? { viewer: { login: 'marta' }, asked: some(nodes), assigned: some([]), team: some([]) } : { viewer: { pullRequests: { nodes: [] } }, ...Object.fromEntries(repositories) }
  process.stdout.write(JSON.stringify({ data }))
}
