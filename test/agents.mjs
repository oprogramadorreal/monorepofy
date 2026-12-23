// The agents' server, for the tests.
import { PassThrough } from 'node:stream'
import { talkTo } from '../demo/agent.mjs'
import { serve } from '../src/server.mjs'
import { gitHub, orcaProjects } from './helpers.mjs'

/** A server in this process, where GitHub has these pull requests. */
export function startServer(folder, pulls = {}, { visibility } = {}) {
  const [input, output] = [new PassThrough(), new PassThrough()]
  serve({ input, output, folder, others: { ask: gitHub(pulls, { visibility }), projects: async () => orcaProjects, runs: async () => [] } })
  return { ...talkTo(input, output), input }
}
